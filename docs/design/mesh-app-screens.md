# The app on the mesh: what each call and screen becomes

Status: built, on the branch of [the cut-over](mesh.md#the-cut-over), as the second half of part 5d of
[step 5](mesh.md#step-5-in-parts), and kept up as the later parts gave more names an answer. This note is the map: every name the app asks a Pikibun server by, every screen,
and what becomes of each. [What is built](#what-is-built) says how much of it exists and how it was checked. Where a
choice here is the owner's to make, it is marked **Proposed**.

The app (`apps/nsh`, with `packages/client`) asked a Pikibun server everything through one function, `Api`: a
method and a path, and an answer. It is now a peer: a device with a key, enrolled into its person's devices,
which keeps its person's and its workspaces' logs and asks hosts for sessions
([an app's side](mesh-apps.md#an-apps-side), `MeshClient`). Nothing it shows comes from a Pikibun server.

## One door, and a table behind it

The screens go on asking through one function, by the names they had. What answers is no longer a Pikibun server:
a table (`packages/client/src/mesh-map.ts`) gives each name exactly one of five fates.

| Fate | What answers |
|---|---|
| The logs | `MeshClient`, from the logs this device keeps, or by signing an operation into one and telling the peers that are up |
| A host | The host that keeps the session, or each host of a workspace, asked over iroh, which decides from its own logs |
| The device | The app itself, from its own storage |
| Gone | Nothing: the name is refused, and says what is in its place |
| Waits | Nothing: the name is refused, and says what it waits for: step 7, an open question, or nothing that is planned ([what went with the Pikibun server](mesh.md#what-went-with-the-pikibun-server)) |

- **Why the names stay.** The app has about three hundred places that ask, in sixty files. Each asks for one thing
  by one name, and the name is the smallest thing that can be mapped, counted and checked. A screen that asks for
  something the mesh has is answered as before and needs no change; one that asks for something that waits is told
  so, in words, where its content was.
- **The names are no longer addresses.** Nothing is fetched from them. A name the table lacks is refused as unknown,
  so no call can reach a Pikibun server by being forgotten: there is no HTTP client behind the door.
- **Nothing falls back.** A name that is gone or waits is never asked of a Pikibun server, by any build.
- **The table is checked.** `tests/mesh-app-map.test.ts` fails where a name in the app's sources isn't in the
  table, where a row has two fates, and where the table below differs from the code's. A name built from parts
  (a session's address, then `/grants`) is checked by its first part only; one the check misses is refused as
  unknown when it is asked.

## The map

<!-- the map: written by tests/mesh-app-map.test.ts -->
The table has 307 names. 226 are ones the app asked a Pikibun server: 55 are now read from or signed into the logs, 93 are asked of a host, 2 are kept on the device, 48 are gone, and 28 wait (0 for step 7, 4 for an open question, and 24 for nothing that is planned: they went with the Pikibun server). 81 are new: 50 the logs', 28 asked of a host, and 3 the device's.

### Asked of the logs this device keeps (105)

| The app asks | What it is |
|---|---|
| `GET /api/me` | Who this device is: its person's name and ID, from their log |
| `PATCH /api/me` | The person's name and the name and address their commits are made with, settings in their log; and their sessions' environment and instructions, private preferences of theirs |
| `GET /api/me/devices` | The person's devices, from their log |
| `DELETE /api/me/devices/:device` | Removing a device, signed into the person's log |
| `PUT, DELETE /api/me/claims/github` | Which GitHub account a person says is theirs: a setting in their log that names a public gist of that account, which names their identity. One of their hosts publishes the gist, and a host checks another person's (new) |
| `POST /api/me/devices/codes` | A code that enrols another device, which this device answers for (new) |
| `POST /api/codes/open` | Whether a code this device showed is still unused (new) |
| `GET, DELETE /api/me/recovery` | The recovery code, on the device that made the person, until it is forgotten there (new) |
| `GET, POST /api/me/backup` | A person's backup: what one would hold, and making one on this device, sealed with a passphrase the device never keeps, with the backup keys of the person's hosts that are up (`backup-keys`) (new) |
| `PUT, DELETE /api/connectors/:host/shares/:workspace` | Offering one of the person's hosts to a workspace, and withdrawing that: an offer in the workspace's log, accepted with it where the person is an owner or admin |
| `GET /api/workspaces/:workspace/offers` | What a workspace's members offer it, and what its owners and admins answered (new) |
| `PUT /api/workspaces/:workspace/offers/:offer` | An owner's or admin's answer to an offer: accepted, disabled or disallowed (new) |
| `POST /api/sync` | Fetching the logs from the peers that are up, now (new) |
| `GET, POST /api/workspaces` | The workspaces this device keeps, and founding one, empty or as a copy of one of the person's templates |
| `POST /api/workspaces/join` | Joining a workspace by a code an owner or admin of it shows (new) |
| `PATCH /api/workspaces/:workspace` | A workspace's name |
| `GET /api/workspaces/:workspace/members` | A workspace's members and their roles |
| `PATCH, DELETE /api/workspaces/:workspace/members/:person` | A member's role, their removal, and leaving |
| `POST /api/workspaces/:workspace/invitations` | A code that admits one person with a role, which this device answers for (new) |
| `POST /api/workspaces/:workspace/hand-over` | Handing a workspace to another member, by founding its successor (new) |
| `GET /api/workspaces/:workspace/network` | A workspace as a network, named by its log's ID: its members' devices, which of them an owner or admin turned off or deleted, and whether it takes requests to join (new) |
| `PUT /api/workspaces/:workspace/network/devices/:device` | Turning a member's device off in a workspace, deleting it from it, or turning it on: a setting in its log that its hosts honour from someone above the device's person (new) |
| `GET, PUT /api/workspaces/:workspace/network/requests` | Whether a workspace takes requests to join by its link, a setting in its log, and who waits: asked of its owners' and admins' hosts, which keep the requests (new) |
| `POST, DELETE /api/workspaces/:workspace/network/requests/:person` | Letting in someone who asked to join, with a role in the workspace's log, or refusing them on the hosts that keep their request (new) |
| `GET /api/workspaces/:workspace/network/link` | A workspace's link to ask to join by: its ID and where its owners' and admins' hosts are reached (new) |
| `GET, PUT /api/workspaces/:workspace/relays` | The relays a workspace's owners and admins name for every device of its members, a setting in its log, and the relay each member's host is reached at (new) |
| `GET /api/relays/workspaces` | The relays this device's workspaces name, which it uses (new) |
| `POST /api/workspaces/ask` | Asking to join a workspace by its network's link, of the hosts it names, and learning the answer (new) |
| `PUT /api/workspaces/:workspace/follow` | Choosing which successor to follow where a workspace's first owner named two (new) |
| `GET, POST /api/workspaces/:workspace/tool-groups`<br>`PATCH, DELETE /api/workspaces/:workspace/tool-groups/:group` | A workspace's tool groups, settings in its log |
| `GET, PUT /api/workspaces/:workspace/room` | A workspace's room: which host keeps it, a setting in its log, starting it on one and closing it ([the room](rooms-and-agents.md#the-room)) (new) |
| `GET, POST /api/workspaces/:workspace/agents` | A workspace's agents, each a setting in its log: a name for instructions, tools, and the models, reasoning levels and hosts it runs on ([a workspace's agents](rooms-and-agents.md#a-workspaces-agents)) (new) |
| `PUT, DELETE /api/workspaces/:workspace/agents/:agent` | Changing one of a workspace's agents, its name too, and removing it: sessions started as it before keep what it was (new) |
| `PUT /api/workspaces/:workspace/members/:person/tool-group` | The tool group a member is in, a setting in the workspace's log |
| `GET, PUT /api/workspaces/:workspace/transcripts` | Whether a workspace's new sessions show brief tool output, a setting in its log. A session is always sent with its latest entries first |
| `GET, PUT /api/workspaces/:workspace/child-sessions` | Whether the sessions that sessions start choose their models, a setting in the workspace's log |
| `GET, PUT /api/workspaces/:workspace/cache-warming` | How a workspace's sessions keep their models' prompt caches warm, a setting in its log |
| `GET, PUT /api/workspaces/:workspace/packing` | Whether a workspace's archived sessions are packed by their hosts after a week, a setting in its log |
| `GET, PUT /api/workspaces/:workspace/memory-store` | Where a workspace keeps its memory: its database, or a branch and folder of one of its repositories ([memory kept in a repository](workspace-memory-repository.md)), a setting in its log (new) |
| `GET, PUT /api/workspaces/:workspace/attachments` | How large a file attached in a workspace may be, a setting in its log |
| `GET /api/connectors` | The hosts of this person and of their workspaces' members: the devices of kind host in their logs |
| `DELETE /api/connectors/:host` | Removing a host of one's own: a device removed in its person's log |
| `GET /api/workspaces/:workspace/model-keys` | The model keys members lend a workspace: offers in its log, each kept by its lender's hosts, which run the members' sessions on it (new) |
| `PUT, DELETE /api/workspaces/:workspace/model-keys/:key` | Lending a model key to a workspace, and taking it back: an offer in the workspace's log (new) |
| `GET /api/trusted-hosts`<br>`PUT, DELETE /api/trusted-hosts/:host` | The hosts a person trusts with their tokens, a setting in their log: tokens go between those hosts |
| `GET /api/served-hosts` | The other members' hosts on which a person's own sessions are served by the tokens their own hosts keep, and which act for them on the workspace's other hosts, a setting in their log (new) |
| `PUT, DELETE /api/served-hosts/:host` | Letting a person's tokens serve their own sessions on another member's host, and that host act for them on the workspace's other hosts, and stopping: it asks one of the person's hosts, which keeps the tokens (new) |
| `GET, PUT, DELETE /api/workspaces/:workspace/extensions` | A workspace's extensions: offers in its log, each a package pinned to a version and a digest or one of Pikibun's own, which its owners and admins accept, disable or disallow |
| `GET, POST /api/workspaces/:workspace/skills` | The skills and plugins members offer a workspace: offers in its log, each naming its files by their digest, which one of the offering person's hosts keeps and gives to the other members' hosts (new) |
| `DELETE /api/workspaces/:workspace/skills/:offer` | Taking a skill or a plugin back, by whoever offered it (new) |
| `GET, POST /api/workspaces/:workspace/connections` | The accounts members lend a workspace: offers in its log, each used by its lender's hosts |
| `DELETE /api/workspaces/:workspace/connections/:connection` | Taking a lent account back, by whoever lent it |
| `GET, POST /api/workspaces/:workspace/repositories`<br>`DELETE /api/workspaces/:workspace/repositories/:repository` | A workspace's repositories, each a setting in its log |
| `PUT /api/workspaces/:workspace/repositories/:repository/lfs` | Git LFS for one of a workspace's repositories, in its setting |
| `PUT /api/workspaces/:workspace/repositories/:repository/push-policy` | Whether sessions may push to one of a workspace's repositories' default branch, in its setting, which the pushing host checks (new) |
| `GET, PUT /api/workspaces/:workspace/github-reach` | Whether a member's own messages in their own sessions reach any GitHub repository their account can, beyond the workspace's: a setting in their log, off until they turn it on (new) |
| `GET, POST /api/workspaces/:workspace/sources` | The documents members lend a workspace: offers in its log, each read through its lender's host with the account that host keeps |
| `DELETE /api/workspaces/:workspace/sources/:source` | Taking a lent document back, by whoever lent it |
| `GET /api/workspaces/:workspace/mcp-servers` | The MCP servers members lend a workspace: offers in its log, each called through its lender's host |
| `PUT, DELETE /api/workspaces/:workspace/mcp-servers/:connection` | Lending an MCP server to a workspace, and taking it back: an offer in the workspace's log |
| `GET, PUT /api/workspaces/:workspace/network-policy` | A workspace's network policy, a setting in its log |
| `GET, PUT /api/workspaces/:workspace/database-home` | Which host keeps a workspace's database: the hosts its members offered, and the one an owner or admin chose, settings and offers in its log (new) |
| `GET /api/workspaces/:workspace/auto-mode` | Whether Auto chooses each message's model in a workspace: an extension of its log, which the session's host answers by choosing among its own models |
| `GET, PUT /api/workspaces/:workspace/auto-mode/models` | The models a member lets Auto choose for their own messages in a workspace, a setting in their log |
| `GET /api/workspaces/:workspace/export` | A workspace's export, made on this device as one file: its members, roles, settings, offers and their answers and the history of its log, as this device keeps them, and the sessions its members' hosts list |
| `PATCH /api/connectors/:host` | Renaming or describing one of the person's hosts: settings in their log that name the device, shown instead of the name it was enrolled with, and say what it is for |
| `PUT, DELETE /api/workspaces/:workspace/connectors/:host/description` | An owner's or admin's word on what a workspace says a host is for: accepting its owner's description, replacing it, or neither, a setting in the workspace's log ([host descriptions](host-descriptions.md)) (new) |

### Asked of a host (121)

| The app asks | What it is |
|---|---|
| `GET /api/waiting` | What waits for the person beside their sessions, from every workspace: messages of its room that mention them and they haven't answered, and, for an owner or admin, who asked to join and what members offer (new) |
| `GET, POST /api/me/backup/account` | A person's backup kept by their account: which of their hosts is signed in to an account service and what it keeps, and a backup sealed on this device kept there through that host (new) |
| `GET /api/me/backup/keys` | Which of a person's hosts didn't answer for their backup keys, and whose key none of those that did holds (`backup-keys`) (new) |
| `GET, POST /api/git/accounts` | A person's tokens for Git hosts, each kept by their own hosts and asked of them |
| `PUT, DELETE /api/git/accounts/github` | A person's token for github.com, kept by their own hosts |
| `POST /api/git/accounts/github/device` | Signing in to GitHub by a code shown on a device: one of the person's hosts asks GitHub for the code with Pikibun's OAuth app, which needs no secret, and keeps the token it grants |
| `POST /api/git/accounts/github/device/:code` | Whether GitHub granted the sign-in yet, asked by the host it started on |
| `DELETE /api/git/accounts/:account` | Forgetting a token, on every host of the person's that keeps it |
| `GET /api/git/accounts/:account/repositories` | What a github.com token reaches, or one repository any forge's token reads, asked of the forge by a host that keeps it |
| `GET, POST /api/me/model-keys` | A person's keys for model providers, each kept by their own hosts and passed between the hosts they trust, which run their sessions on its models (new) |
| `DELETE /api/me/model-keys/:key` | Forgetting a model key, on every host of the person's that keeps it (new) |
| `GET, POST /api/me/library` | A person's library of skills and plugins, kept by their hosts and passed between all of them, which give it to every session of the person's own (new) |
| `DELETE /api/me/library/:item` | Taking a skill or a plugin out of a person's library, on every host of theirs that answers (new) |
| `GET, POST /api/me/templates` | A person's workspace templates: a workspace's settings and extensions, saved by one of their hosts from its log and passed between all of them (new) |
| `DELETE /api/me/templates/:template` | Removing a workspace template, on every host of the person's that answers (new) |
| `GET /api/workspaces/:workspace/connections/:connection/repositories` | What a lent github.com account reaches, asked by its lender of a host that keeps it |
| `GET /api/workspaces/:workspace/connectors` | A workspace's hosts, named by its members' logs and each asked what it offers |
| `GET /api/workspaces/:workspace/models` | The models a workspace's hosts offer the asking person |
| `GET, POST /api/sessions` | The sessions each host of each workspace keeps, and starting one on a host |
| `GET /api/sessions/:session` | A session's record, from its host's list, with what this person may do in it |
| `GET /api/sessions/:session/view` | A session's view |
| `GET /api/sessions/:session/entries` | Earlier entries of a conversation |
| `GET /api/sessions/:session/events` | A session's watch: its view, then what changed |
| `POST /api/sessions/:session/submit` | A message to a session |
| `POST /api/sessions/:session/ask` | A side ask |
| `POST /api/sessions/:session/stop` | Stopping a session's work |
| `POST /api/sessions/:session/withdraw` | Taking a queued message back |
| `POST /api/sessions/:session/revert` | Rewinding a conversation to a message |
| `POST /api/sessions/:session/restart` | Restarting a session, by its owner |
| `GET /api/sessions/:session/files` | A session's files |
| `GET /api/sessions/:session/changes` | What Git sees in a session's worktree |
| `GET /api/sessions/:session/images` | An image of a message |
| `GET /api/sessions/:session/artifacts` | A session's artifacts |
| `GET /api/sessions/:session/resources` | What a session uses of its host |
| `POST /api/sessions/:session/uploads` | A file attached to a message |
| `GET, POST /api/sessions/:session/grants` | A session's roles, kept on its host |
| `DELETE /api/sessions/:session/grants/:person` | Taking a session role away |
| `PATCH /api/sessions/:session` | A session's title, and brief tool output for everyone, kept on its host |
| `POST /api/sessions/:session/archive`<br>`POST /api/sessions/:session/unarchive` | Archiving a session, kept on its host |
| `POST /api/sessions/:session/pack` | Packing an archived session's files, by its owner |
| `POST /api/sessions/:session/tunnel/stop` | Taking a session's tunnel offline |
| `POST /api/sessions/:session/sudo` | A session's sudo prompt, answered by its host's own person in their own session |
| `POST /api/sessions/:session/translate` | A message translated by the model its reader chose, which the session's host runs: refused where the host doesn't offer that model, and kept in no transcript (new) |
| `GET /api/sessions/:session/audit` | A session's activity: what its host recorded of who changed it |
| `GET /api/source-accounts` | A person's document accounts, each kept by one of their own hosts, which reads with it |
| `PUT, DELETE /api/source-accounts/:provider` | Keeping a Notion, Google Drive or Feishu account by its secret on one of a person's hosts, and forgetting any document account |
| `POST /api/source-accounts/:provider/sign-in` | Signing one of a person's hosts in to Notion, Google Drive, Dropbox or OneDrive on the provider's page, which comes back to 127.0.0.1 on the host's computer |
| `POST /api/source-accounts/sign-in/finish` | Ending a document provider's sign-in with the address its page went to, where the browser isn't on the host's computer |
| `GET, POST /api/mcp-connections` | A person's remote MCP servers, each kept with its sign-in by one of their own hosts, which calls it |
| `DELETE /api/mcp-connections/:connection` | Forgetting an MCP server and its sign-in, on the host that keeps it |
| `POST /api/mcp-connections/:connection/discover` | Asking an MCP server for its tools again, by the host that keeps it |
| `PUT /api/mcp-connections/:connection/read-only` | Which of an MCP server's tools only read, kept by the host that keeps it |
| `PUT /api/mcp-connections/:connection/own-sessions` | Whether a person's own sessions use an MCP server of theirs, in every workspace, kept by the host that keeps it (new) |
| `POST /api/mcp-connections/:connection/sign-in` | Signing in to an MCP server with OAuth: the host that keeps it gives the address to open, and waits for that page to come back to it |
| `POST /api/mcp-connections/:connection/sign-in/finish` | Ending an OAuth sign-in with the address its page went to, where the browser isn't on the host's computer |
| `GET, PUT /api/workspaces/:workspace/memory` | A workspace's memory: its instructions and what its sessions learned, kept in the workspace's database by the host that keeps it; where one of its repositories keeps it instead, the `GET` says where, and the `PUT` is refused |
| `POST /api/workspaces/:workspace/memory/notes` | Accepting or dismissing the notes agents proposed for a workspace's memory, on the host that keeps its database |
| `GET, POST /api/workspaces/:workspace/schedules`<br>`PATCH, DELETE /api/workspaces/:workspace/schedules/:schedule`<br>`POST /api/workspaces/:workspace/schedules/:schedule/run` | A workspace's schedules that belong to no session, kept in its database by the host that keeps it, which starts each run on the host the schedule names |
| `PATCH /api/connectors/:host/config` | A host's own settings, which the host keeps and changes for its own person's devices |
| `PATCH /api/connectors/:host/models` | Which of its models a host offers, which it keeps and changes for its own person's devices |
| `PUT, DELETE /api/connectors/:host/host-grants/:workspace` | Host commands, and sessions on the host, for the members a host's person grants them to: kept by the host and asked of it |
| `GET /api/connectors/:host/extensions` | Which extensions one of the person's own hosts has, and which of its workspaces' it lacks or fetches on first use |
| `POST /api/connectors/:host/extensions/requests` | Installing or removing an extension on one of the person's own hosts, which the host does while it is asked |
| `GET /api/connectors/:host/directories` | Browsing the directories of one of the person's own hosts |
| `GET, POST /api/connectors/:host/former-sessions` | The sessions the previous version, with a Pikibun server, left on one of the person's own hosts, and bringing theirs into a workspace (new) |
| `GET /api/connectors/:host/agent-activity` | What agents did on one of the person's own hosts in the last seven days outside the sandbox or across workspaces, from the host's ledger of what it allowed (new) |
| `POST /api/sessions/:session/fork` | A session started on the same host with another's conversation up to an entry |
| `POST /api/sessions/:session/media` | Playing a video or a sound, or showing an image or a 3D model, from a session's files, or downloading any of them: read from its host in parts and kept on this device while it is shown, each message's copy kept for when that message is shown again |
| `POST /api/sessions/:session/migrate` | Moving a session to another host: its host sets it aside for the other, which makes it again and tells the first, which archives its own |
| `GET /api/sessions/:session/migrations` | A session's moves under way: none, since a move is one step |
| `POST /api/sessions/:session/backup` | A session's backup, made by its host and kept by a host of its owner's, in its own state or with the storage provider set on it |
| `GET /api/sessions/:session/backups` | A session's backups, asked of its owner's hosts |
| `POST /api/sessions/:session/backups/:backup/restore` | A session made again from a backup, on the host the first is on or another |
| `GET, POST /api/workspaces/:workspace/room/messages` | The messages of a workspace's room, kept by its host, each with how the threads of the agents it mentions go (new) |
| `GET, PUT /api/workspaces/:workspace/room/storage` | How the host that keeps a workspace's room keeps it: how much, and whether the messages' text is encrypted there, which owners and admins choose (new) |
| `PATCH, DELETE /api/workspaces/:workspace/room/messages/:message` | Changing a message's text, and deleting it (new) |
| `POST /api/workspaces/:workspace/room/messages/:message/threads/:agent` | Starting the thread of an agent a message mentions, by its author, where it didn't start: on the host the message names, or on another it then names (new) |
| `GET /api/sessions/:session/reply` | The start of a session's last reply, or all of it with full=1, and the replies it suggests, read from its view in brief (new) |
| `GET /api/sessions/:session/export` | A session's export, made by its host for whoever may read the session: its conversation, its record, its activity, and the messages and schedules it has |
| `GET /api/sessions/:session/connections` | The sessions a session started and the messages between it and others, on its host |
| `GET, POST /api/sessions/:session/schedules`<br>`PATCH, DELETE /api/sessions/:session/schedules/:schedule`<br>`POST /api/sessions/:session/schedules/:schedule/run` | A session's schedules, kept and run by its host |
| `GET /api/sessions/:session/pull-request` | A pull request's files and commits, read in the app from the session's host, with the credential that pushed |
| `GET, PUT, DELETE /api/sessions/:session/link` | A session's read-only share link: a secret its host keeps beside the session's roles, which its owner makes and its owner or a manager turns off |
| `POST /api/sessions/:session/link/excerpts` | A read-only share link of some of a session's messages, which its owner chose: a secret its host keeps beside the session's roles (new) |
| `DELETE /api/sessions/:session/link/excerpts/:excerpt` | Turning off a share link of some of a session's messages, by its owner or a manager (new) |
| `GET /api/shared` | The session a share link opens, asked of its host with the link's secret: its title, its owner's name, whether it is archived, and how many messages a link of some of them shows |
| `GET /api/shared/view` | What a share link's reader sees: the session's shared conversation, or the messages a link of some of them names, as a viewer would, without side asks or who sent each message |
| `GET /api/notifications/config` | A person's notification preferences and the browsers told of them, kept by their own hosts, with the Web Push key of the one that pushes to their browsers |
| `PUT /api/notifications/preferences` | Which events a person is told of, and whether sessions' titles show, kept by each of their own hosts |
| `POST /api/notifications/devices` | A browser's push subscription, kept by one of its person's own hosts, which sends it Web Push itself. The iPhone and iPad app is refused: nothing pushes to it |
| `DELETE /api/notifications/devices/:device` | Removing a browser's push subscription from the host that keeps it |
| `POST /api/notifications/test` | A test notification, pushed by the person's own hosts to their browsers |
| `POST /api/notifications/handled` | Which notifications this device took from a feed, told to the hosts that keep them |
| `GET /api/notifications/feed` | What the sessions a person owns or last sent a message to need of them, read from each host that runs them |

### Kept on this device (5)

| The app asks | What it is |
|---|---|
| `PUT /api/workspaces/order` | The order of the workspaces in the list, one of a person's private preferences: kept on this device and passed to their own hosts, in no log |
| `PUT /api/workspaces/:workspace/hidden` | Hiding a workspace from the list, one of a person's private preferences: kept on this device and passed to their own hosts, in no log |
| `POST /api/sessions/:session/media/release` | Letting go of a file from a session's worktree that a message, the Files tab, a copy or a download held: one no message keeps is dropped at once, the others once the device keeps more than its limit (new) |
| `GET, PUT /api/me/preferences` | A person's private preferences (the theme, the language, the order of the workspaces and which are hidden, their sessions' environment and instructions, the host, model and reasoning level a new session starts with, their hosts' defaults, and the model and language messages are translated with): kept on this device and passed to their own hosts, in no log (new) |

### Gone with the Pikibun server (48)

| The app asks | What it is | In its place |
|---|---|---|
| `GET, POST /api/workspaces/:workspace/push-identities`<br>`DELETE /api/workspaces/:workspace/push-identities/:identity`<br>`POST /api/workspaces/:workspace/push-identities/:identity/authorize` | A workspace's push identities | an account a member lends the workspace (/api/workspaces/:workspace/connections), which its lender's hosts push the sessions' own branches with |
| `GET /api/health` | What a Pikibun server offers for signing in | the app asks no Pikibun server what it is |
| `GET /api/auth/github` | Signing in with GitHub | a device is enrolled by a code from one of its person's devices, or founds a person |
| `POST /api/auth/github/start` | Signing in with GitHub for an invitation | a device is enrolled by a code from one of its person's devices, or founds a person |
| `POST /api/auth/password/login` | Signing in with a password | a device is enrolled by a code from one of its person's devices, or founds a person |
| `POST /api/auth/password/signup` | Making an account with a password | a device is enrolled by a code from one of its person's devices, or founds a person |
| `POST /api/auth/native/code` | Signing an app in with a code from a Pikibun server | a device is enrolled by a code from one of its person's devices, or founds a person |
| `POST /api/auth/native/local` | Signing in to a Pikibun server on this computer | a device is enrolled by a code from one of its person's devices, or founds a person |
| `GET /api/auth/local` | The sign-in link of a Pikibun server on this computer | a device is enrolled by a code from one of its person's devices, or founds a person |
| `GET /api/auth/csrf` | A browser session's request token | a request is signed by the device's key, or arrives on a connection iroh authenticated |
| `POST /api/auth/logout` | Signing out | a device leaves by being removed in its person's log |
| `POST /api/me/username` | Choosing a username | a person has a name in their log, and no account |
| `POST, DELETE /api/me/password` | An account's password | a person has no account |
| `POST /api/me/app-codes`<br>`GET, DELETE /api/me/app-codes/:code` | A code that signs an app in to a Pikibun server | a code that enrols a device (/api/me/devices/codes) |
| `GET /api/admin/overview` | A Pikibun server's administration | nobody administers a mesh: a workspace's owners remove its members, and a person removes their own devices |
| `GET /api/admin/users` | A Pikibun server's accounts | nobody administers a mesh: a workspace's owners remove its members, and a person removes their own devices |
| `GET /api/admin/workspaces` | A Pikibun server's workspaces | nobody administers a mesh: a workspace's owners remove its members, and a person removes their own devices |
| `GET /api/admin/hosts` | A Pikibun server's hosts | nobody administers a mesh: a workspace's owners remove its members, and a person removes their own devices |
| `POST /api/admin/users/:user/suspend`<br>`POST /api/admin/users/:user/unsuspend` | Suspending an account | nobody administers a mesh: a workspace's owners remove its members, and a person removes their own devices |
| `POST /api/connectors/pairings` | Pairing a host by a code from a Pikibun server | a host is enrolled into its person's devices by a code (pikibun mesh enrol) |
| `DELETE /api/connectors/:host/permanent` | Deleting a host from a Pikibun server | a host is a device, removed in its person's log |
| `GET, PUT, DELETE /api/workspaces/:workspace/invite-link` | A workspace's invite link | an owner or admin shows a code that admits one person with a role (/api/workspaces/:workspace/invitations) |
| `GET /api/workspaces/:workspace/join-requests`<br>`POST /api/workspaces/:workspace/join-requests/:person/accept`<br>`DELETE /api/workspaces/:workspace/join-requests/:person` | Requests to join a workspace | an owner or admin shows a code that admits one person with a role (/api/workspaces/:workspace/invitations) |
| `GET /api/join-requests`<br>`DELETE /api/join-requests/:workspace` | One's own requests to join | an owner or admin shows a code that admits one person with a role (/api/workspaces/:workspace/invitations) |
| `GET, POST, DELETE /api/invite` | Joining by an invite link | joining by a code (/api/workspaces/join) |
| `POST /api/workspaces/:workspace/members` | Adding a member by their account's ID | an owner or admin shows a code that admits one person with a role (/api/workspaces/:workspace/invitations) |
| `DELETE /api/workspaces/:workspace` | Deleting a workspace | nobody deletes a workspace's log: a member leaves it, and its first owner hands it over |
| `GET /api/deleted-workspaces` | Deleted workspaces | nobody deletes a workspace's log: a member leaves it, and its first owner hands it over |
| `POST /api/deleted-workspaces/:workspace/restore` | Restoring a deleted workspace | nobody deletes a workspace's log: a member leaves it, and its first owner hands it over |
| `DELETE /api/deleted-workspaces/:workspace` | Deleting a workspace for good | nobody deletes a workspace's log: a member leaves it, and its first owner hands it over |
| `GET /api/source-accounts/:provider/oauth/start` | Signing in to a document provider on a page that came back to a Pikibun server | a host signs in itself: its sign-in page comes back to the host's own computer (POST /api/source-accounts/:provider/sign-in) |
| `PUT /api/workspaces/:workspace/sources/:source/read-as` | Whose account reads a workspace's source | a document is read with the account of the member who lent it, on their host |
| `POST /api/sessions/:session/migrations/:migration/cancel` | Cancelling a session's move | a move is one step: nothing waits between the host that sets a session aside and the one that makes it again |
| `GET /api/sessions/:session/backups/:backup/download` | Downloading a session's backup | a backup is a file its owner's host keeps, in its state or with the storage provider set on it (pikibun mesh storage) |

### Waiting (28)

| The app asks | What it is | For |
|---|---|---|
| `POST /api/mcp-servers/oauth/app/finish`<br>`GET, POST, PUT, PATCH /api/mcp-connections/*`<br>`DELETE /api/mcp-connections/:connection/*` | A person's remote MCP servers and their sign-ins | Nothing planned |
| `PUT /api/workspaces/:workspace/repositories/:repository/:setting` | Who pushes to a repository's default branch, and whose account reads it | Nothing planned |
| `POST /api/workspaces/:workspace/mcp-servers`<br>`GET, POST, PATCH /api/workspaces/:workspace/mcp-servers/*`<br>`DELETE /api/workspaces/:workspace/mcp-servers/:connection/*` | A workspace's MCP servers | Nothing planned |
| `GET, PUT, DELETE /api/workspaces/:workspace/database`<br>`POST /api/workspaces/:workspace/database/import`<br>`PUT /api/workspaces/:workspace/database/automatic-backups`<br>`PUT, DELETE /api/workspaces/:workspace/database/consent` | A workspace's database | Nothing planned |
| `GET /api/workspaces/:workspace/build-caches`<br>`PUT, DELETE /api/workspaces/:workspace/build-caches/:cache` | A workspace's build caches | Nothing planned |
| `POST /api/workspaces/:workspace/preset` | A workspace's presets | Nothing planned |
| `PUT, DELETE /api/connectors/:host/admins/:person` | Other people who manage a host: a host answers for its settings to its own person's devices alone | An open question |
| `PATCH /api/connectors/:host/extensions` | A host's settings for extensions, which a host of the mesh takes from its connector's flags | Nothing planned |
| `PUT /api/sessions/:session/audience-sharing`<br>`GET /api/shared/artifacts` | A page for someone who is no member | An open question |
<!-- the map ends -->

## The screens

| Screen | Becomes |
|---|---|
| Signing in: a Pikibun server's address, GitHub, a password, a code from a signed-in app, a developer token, the list of servers (`screens/SignIn.tsx`) | Gone. In its place, [a first screen](#in-place-of-signing-in) that enrols this device by a code or founds a person |
| Choosing a username (`screens/UsernameSetup.tsx`) | Gone: a person has a name in their log |
| The server switch in the sidebar, **Add a server**, **Servers** under Profile | Gone: there are no servers to switch between |
| Work, and the list of workspaces with their sessions | Each workspace from the logs, and under it the sessions its hosts keep. A host that can't be reached, or that refuses, is named with what it said |
| A new session, on the home and as a page | The workspace from the logs, a host of it that takes sessions from this person, and one of that host's models; on a person's own host with a sandbox, or one whose person granted it, [directly on the computer](mesh-host-settings.md#a-session-on-the-computer-itself) in a folder browsed from it. Choosing its repositories, and choosing a host and model automatically: not built |
| A session: the transcript, the chat box, the queue, stopping, taking a message back, rewinding, restarting, side asks, attached files and images | Its host's: `view`, `entries`, the watch, `submit`, `ask`, `stop`, `withdraw`, `revert`, `restart`, `upload`, `image`, and the sudo prompt, which its host's own person answers in their own session. Forking: [a session started from another's conversation](mesh-sessions.md#what-a-host-keeps-of-a-session), on the same host |
| A session's panel | **Files**, **Changes**, **Artifacts**, **Browser** (which reads the session's files), **Activity** ([what its host recorded](mesh-sessions.md#what-a-host-keeps-of-a-session)), taking a tunnel offline, **Schedules** ([its host's](mesh-between-sessions.md#schedules)), and under **Details** the resources, the session roles, brief tool output and the sessions it started with the messages between them: its host's. Under **Details**, backups and moving to another host: [its host's and its owner's](mesh-moves.md). Under **Details**, **Export**: [its host's](mesh-exports.md#a-sessions-export), for everyone who reads it. **Review** (a pull request's files), and under **Details** the share link: wait |
| A session's menu | Copying its link stays. Renaming, archiving, unarchiving and packing: its host's, which [keeps them](mesh-sessions.md#what-a-host-keeps-of-a-session). Archiving the sessions a session started along with it: not built, each is archived by itself |
| All sessions, and opening one by its ID | The hosts' lists. An ID means a session on one host; the app looks for it among the hosts of its workspaces |
| A shared session, for someone who is no member (`#/shared/…`) | Waits: [an open question](mesh.md#open-questions) |
| Joining a workspace by a link (`#/join/…`) | Joining by a code, pasted or opened as a link |
| You | The person's name: their log. **Devices**, with a code that enrols another, in place of **Signed-in apps** and **Sign in an app**: their log. The recovery code. **Backup**: a file sealed on the device ([backups in the app](mesh-preferences.md#making-a-backup-in-the-app)); kept in an account through one of the person's hosts that is signed in to one ([from the app](mesh-account-backup.md#from-the-app)); the app itself signs in to none. **Models**: the person's own keys for model providers, kept by their trusted hosts and lent to a workspace from there ([model keys](mesh-model-keys.md#from-a-persons-devices)). Git accounts: tokens kept by the person's own hosts and asked of them ([from a person's devices](mesh-credentials.md#from-a-persons-devices)); signing in to GitHub by a device code: gone. The name and address a person commits with: settings of their log. Document accounts and MCP connections: kept by the person's own hosts and asked of them ([connections](mesh-connections.md)), with fewer fields than these screens were written for. Environment variables: [not built](mesh.md#what-went-with-the-pikibun-server). Requests to join: gone |
| Settings › Password | Gone |
| You › Preferences, and showing them | The preferences and the browsers told: kept by the person's own hosts. Showing them: the feeds of the hosts that run the sessions, and Web Push from the person's own hosts ([notifications](mesh-notifications.md)). The iPhone app's pushes while closed: not built |
| Machines | The list: the logs (the devices of kind `host` of this person and of their workspaces' members). Pairing a host by a code from a Pikibun server: gone; a host is enrolled with `pikibun mesh enrol`. Sharing a host with a workspace: [an offer in that workspace's log](mesh-offers.md#a-shared-host), which waits there for an owner or admin unless the person is one. Trusting one of one's own hosts with one's tokens: a setting of the person's log ([the hosts a person trusts](mesh-credentials.md#the-hosts-a-person-trusts)); nobody's token goes to another person's host. A person's own host's configuration, compaction, models and host command access: [the host's own, asked of it](mesh-host-settings.md). Its admins, its extensions and renaming it: not built |
| A workspace's page | The list, founding one, its name, its members and their roles, inviting by a code, leaving, handing it over, and its tool groups, its repositories, its network policy, what its members offer it, its extensions, the accounts lent to it, and its settings for transcripts, attached files, cache warming, automatic packing and the sessions that sessions start: the logs. Deleting and restoring, the invite link, requests to join, adding a member by an ID, push identities and GitHub reach: gone. Sources and MCP servers: what members lend it, from its log ([connections](mesh-connections.md)); adding one as its owner did on a Pikibun server is not built. **Data export**: [made on this device](mesh-exports.md#a-workspaces-export) from its log and its hosts' lists, for every member. The database, build caches, memory, schedules and presets: [not built](mesh.md#what-went-with-the-pikibun-server) |
| Settings › Sharing MCP servers | On the workspace's **Tools** tab: the servers its members lend it, which its owners and admins answer, from its log; lending one, through the host of the person's that keeps it ([the design](mesh-connections.md#lending-one)) |
| Settings › Administration | Gone: nobody administers a mesh |
| Settings › Local hosts (the desktop builds) | A host this app starts is [enrolled as one of the app's person's devices](mesh-host-alone.md#the-apps-host), by a code the app makes, and says whose device it is. One that is another identity's device isn't started. Pairing with a Pikibun server: gone |
| Settings › Self host (the desktop builds) | Gone with what it ran: a Pikibun server on this computer |
| You › Preferences | The theme and the language are the person's [private preferences](mesh-preferences.md#a-persons-private-preferences): kept on the device and passed to their other devices through their own hosts |
| The app's own updates, the command palette | As they were: none of them asked a Pikibun server |

## In place of signing in

**Proposed**, and told to the owner, who hasn't answered: an app is nobody's device until it is enrolled or told to
found a person ([whose device it is](mesh-apps.md#whose-device-it-is)). So the first screen offers two things and
nothing else:

- **Enrol this device** by a code that one of the person's devices shows: pasted, or opened as a link
  (`pikibun://mesh/enrol?code=…`, and on the web `#/enrol/…`), which the app already draws and takes as a QR code.
  A code says nothing of its device but its key, so the screen shows the first characters of that key, and asks
  before it enrols where a link opened it.
- **Start as a new person.** The app founds a person with itself as the first device, and shows the recovery code
  once, on a screen that is left only by saying it was written down. Until the person has the code forgotten on the
  device, the app reminds them that the device still keeps it, as a host does
  ([whose device a host is](mesh-hosts.md#whose-device-a-host-is)).
- **Restore from a backup**, in the native and terminal builds: a file a backup was saved as, and its passphrase
  ([restoring on the first screen](mesh-preferences.md#restoring-one-on-the-first-screen)).

**You › Devices** lists the person's devices from their log, shows a code that enrols
another (as text, a link and a QR code, for fifteen minutes and one use), and removes one. A device removes only
the ones enrolled after it ([a person's log](mesh-log.md#a-persons-log)), and the list says so where it can't.

## Workspaces and people

- **A workspace is its log**, named by its log's ID, which changes when its first owner hands it over: the app
  follows, as hosts do, and addresses that carry the old ID lead to the workspace it became.
- **Members** are people, each with the name their own log gives and the number of their devices.
- **Inviting** is a code for one person, with a role, that works once within fifteen minutes and is answered by
  the device that showed it, so that device has to stay open until the code is used
  ([codes](mesh-hosts.md#codes)). Adding someone by an ID is gone. The invite link that many people could ask to
  join by, and the requests an owner then accepted, came back as a network's link, which an owner or admin turns
  on and answers from the workspace's **Network** section ([joining by a network's link](mesh-networks.md#joining-by-a-networks-link)).
- **Leaving** is a person's own operation. **Deleting a workspace is gone** (**proposed**): nobody deletes a log
  that every member's device keeps. A member leaves; the first owner, whom nothing removes, hands it over.
- **The order of the workspaces and which are hidden** are a person's private preferences (**proposed**): kept on
  the device and passed to their other devices through their own hosts, in no log
  ([private preferences](mesh-preferences.md#a-persons-private-preferences)).

## Sessions

- **A session is on a host.** The app lists a workspace's hosts from the logs and asks each. What a person may do
  in a session is shown from the same rules a host decides by (`packages/shared/src/mesh-sessions.ts`), computed
  on the app from its own copy of the logs: for showing, never for allowing.
- **The watch replaces the event stream.** The app's live-session code followed a Pikibun server's event stream
  and read a session's record every thirty seconds to learn whether it was still allowed. A host's watch says both:
  it sends the view and what changed, and ends, saying why, when the asker may no longer read.
- **What a session of the mesh can't do** is [listed with the hosts' part](mesh-sessions.md#not-built), and shown
  as waiting.
- **An address a host gives is opened only where it is a web or mail address** (`openExternal`): a session's pull
  request and its tunnel come from its host, which may be another member's. A host's artifacts are checked for
  their shape before they are shown, as the Pikibun server checked them. The rest of what a host answers is taken
  as it is: a host that lies about a session's view can show its members nonsense, and no more.

## What waits, and how it is shown

A name that waits is refused by the door with one sentence: what it is, and what it waits for. The screen that
asked shows that sentence where its content was, as it shows any refusal. Nothing is hidden for waiting, and a
section whose every part waits says so once.

## The builds

The app runs in Native Shell's own JavaScript engine on every platform, the web included, where that engine is
WebAssembly inside the page. So the app never holds `MeshClient` itself. It holds an `AppMesh`
(`apps/nsh/src/lib/mesh.ts`): the door, who the device is, enrolling and founding, following a session, and being
told that the logs changed. Everything that crosses it is plain values, so it can be on the other side of a bridge.
`openMesh()` opens the platform's, and `provideMesh()` gives it another: that is the seam.

### The web build

Plain files that anything can serve, with no Pikibun server behind them ([decision 10](mesh.md#decisions)).

- **`MeshClient` runs in the page's own JavaScript**, not in Native Shell's engine: `mesh-page.js`
  (`packages/client/src/mesh-page.ts`, bundled by `scripts/nsh.mjs`), with iroh in WebAssembly beside it
  (`mesh_wasm.js` and `mesh_wasm_bg.wasm`, from `packages/mesh-wasm`). The peer it opens is
  [the browser's](mesh-browser.md#the-browsers-half) as it is (`openBrowserPeer`), so the page's device key is one
  it can use and can't export, and it proves each connection to a host with it. The page has the browser's WebCrypto and
  IndexedDB, which is where [part 5b](mesh-browser.md) proved all of this; Native Shell's engine exports no
  private key ([what it supplies](mesh-apps.md#the-device-keys-signing)), and has no IndexedDB.
- **The bridge is the page's host** (`apps/nsh/web/host.js`, Native Shell's `web.host`): the app calls
  `mesh.open`, `mesh.identity`, `mesh.enrol`, `mesh.api`, `mesh.relays` and the rest, each answered with a value or with a
  refusal's status, code and sentence; the page sends `mesh.change` when the logs changed and `mesh.view` for each
  view of a session being followed. A view crosses whole each time it changes.
- **It is a `browser` device**: enrolled by a code for the seven days the enrolling device writes, founding no
  person and enrolling no other device ([an app's side](mesh-apps.md#whose-device-it-is)). So the first screen in
  a browser offers enrolling alone.
- **Its key, its logs and its own few things are in IndexedDB** (`pikibun-mesh`), as
  [a browser keeps them](mesh-browser.md#what-a-browser-keeps). The app's part had a storage of its own with a key
  the page could read; a host refuses such a browser since the browser became a proper peer, and that storage is
  deleted.
- **A release's build is signed, and a browser keeps to it.** The build lists every file in `web-build.json`; the
  release signs it, and `sw.js` keeps a browser to the signed build it took, while the page's part stops signing
  where the site replaces that worker ([signed web builds](mesh-web-signed.md)). Anyone's own build is unsigned, and
  runs as before.
- **Its relays are its workspaces', and the page's where none names any.** A file `mesh.json` beside the page,
  `{ "relays": ["https://…"] }`, names the page's; without it the page uses iroh's public relays. **Proposed**:
  whoever serves the page chooses its relays, as they choose the page. Where a workspace of the browser's person
  names relays a browser can use, it uses those ([a workspace's relays](mesh-relays.md#a-workspaces-relays)); the
  browser chooses none of its own.
- **Building it needs Rust**, for `packages/mesh-wasm` ([building it](mesh-browser.md#building-it)), unless its
  `pkg/` is already built. `pnpm build` therefore no longer runs on a computer with Node.js alone. The entry that
  joins the page's part to iroh's WebAssembly is `scripts/mesh-page.ts`: `packages/client` imports nothing but
  `packages/shared`, and stays so. `scripts/nsh.mjs` loads esbuild and the WebAssembly's build only when it
  builds the web site, so that its other commands still run with Node.js alone, as the release's packaging does.

### The terminal and native builds

Their transport is iroh in the Rust module of [part 5c](mesh-native.md). There `MeshClient` runs in Native Shell's
engine, behind the same `AppMesh` (`apps/nsh/src/lib/mesh-engine.ts`), keeping its logs and its key under the
app's data folder ([the app itself](mesh-native.md#the-app-itself)). A build that links the module reaches the
mesh: checked headless and in a terminal, on Linux. Every package links it, and the terminal app's hosts are built
with it; a test or a development run does only where told to, and otherwise says on its first screen that it was
built without it.

## The door

`createMeshDoor` (`packages/client/src/mesh-api.ts`) is the function behind the door: given a `MeshClient`, which
keeps the person's private preferences beside its logs, it answers every name of the table, with the shapes the
screens were written for.

- **A session's name is its ID and its host's key**, joined by a dot. Two hosts may keep sessions with one ID
  ([what a request names](mesh-sessions.md#what-a-request-names)), and an ID alone doesn't say whom to ask. So a
  link to a session says where it is, and opening one asks one host and not every host of every workspace.
- **A model's name is its host's key, its provider and its ID.** A model is one host's offer to one person, and
  starting a session with it names the host.
- **A host is a device.** What the screens knew as a host's record is made from its person's log (its key, its
  name, whose it is) and from what it answered: whether it was reached, whether it takes sessions from the asking
  person, and with which models. A person's own host also says what it runs on, whether it has a sandbox, its
  version, its hardware and its settings; another member's doesn't, so the app says "Sandbox unverified" of it.
- **Hosts are asked one at a time and remembered briefly.** An answer is reused for two seconds, so that the
  screens that ask for a workspace's hosts, its models and its sessions together ask each host once. A host that
  couldn't be reached within eight seconds isn't tried again for thirty: the lists are read every ten to thirty
  seconds, and would otherwise wait eight seconds each time for a host that is switched off. Asking to sync
  forgets what was remembered.
- **A watch that can't begin is given up on as soon as a list is.** A host is given eight seconds to answer the
  start of a watch, as it is to list its sessions, so that a session whose host is away says so and is tried again
  with a growing pause, where iroh alone would take about thirty seconds to give up on the address.
- **A list doesn't say everything a record did.** A host's list has a session's title, owner, model, when it was
  made, whether it is archived, the pull request it opened, the session that started it and when it is next woken.
  It doesn't say whether the session is working, so the list shows no activity; nor which session roles
  it gave, so a person's permissions in the list are their workspace role's, and a session role shows only once
  the session is opened by someone who manages it.
- **A change says whom it reached.** A role, a removal and a hand-over answer with how many of the devices they
  were told to were reached ([decision 4](mesh.md#decisions)).
- **Tool groups are the settings a host reads** ([tool groups](mesh-sessions.md#tool-groups)): a group's ID is its
  setting's key, a group for owners and admins is one an owner made under the reserved keys, and a member is put
  only in a group of their own kind.
- **A profile is three settings of a person's log**: their name, and the name and address they commit with.
  Their environment variables are refused as not built.

## What is built

- **The map**: the table, its check, and this note.
- **The door**, with every name of the table that the logs, a host or the device answers.
- **The app on the door.** It opens its mesh where it restored a sign-in, and has no HTTP client: `createApi`, the
  event stream's reader and everything that signed in are deleted, with the screens that are gone (signing in,
  choosing a username, the password, administration, requests to join, signing an app in, self hosting, the server
  switch, a shared session's page).
- **The first screen** (`screens/Enrol.tsx`): enrolling by a code pasted or opened as a link, founding a person
  where the device may, the recovery code shown once and the reminder until it is forgotten on the device, and
  restoring from a backup ([part 7c](mesh-preferences.md)).
- **A backup** under You › Devices, and the person's private preferences between their devices
  ([part 7c](mesh-preferences.md)).
- **Devices and the recovery code** under You › Devices, with a code that enrols another device as text, a
  link and a QR code.
- **Workspaces**: the list, founding, the name, members with their roles, inviting by a code and joining by one,
  leaving, handing over, and choosing a successor to follow.
- **Sessions**: the list, a new one, the conversation followed by its host's watch
  (`packages/client/src/live-session.ts`), messages, and what the panel reads of its host.
- **What waits** says its sentence where a screen asks for it. A new session starts with an empty worktree and
  says why; Local hosts and a shared session's page each say theirs once.
- **The web build**, as above.

### How it was checked

- `tests/mesh-app-map.test.ts` (the table against the app's sources and against this note) and
  `tests/mesh-app.test.ts`, in Node.js, between apps and hosts on one computer with no relay, on Linux; CI's
  `platforms` job runs the second on macOS and Windows too, but for the test that starts a session, which is
  skipped on Windows with [the others that do](mesh-sessions.md#what-is-built). What was checked: a device that is
  nobody's is told so; one that founds a person reads its profile, shows and forgets its recovery code, shows a
  code that enrols another device and learns when it was used, lists its devices with which of them it may remove,
  and removes one; a workspace is founded, renamed, joined by a code, left, and handed over, after which its old
  ID leads to its successor; roles change and say whom they reached; a tool group an app makes and puts a member
  in is the one that member's host reads; the order of the workspaces and which are hidden stay on the device; a
  workspace's hosts are listed with the one that is off said to be unreachable; a session is started with a host's
  model, listed, read, sent a message, followed until its answer, and its files, changes, resources, artifacts and
  session roles read; a viewer reads and is refused the rest; a removal ends the removed member's watch; every
  name that waits or is gone is refused with its sentence, and no request leaves the device for a Pikibun server.
  The live session, over the same door: it shows a session's record and the host's view, keeps the view for the
  next time the session is opened, follows nothing while the app is in the background and catches up when it is in
  front again, tries a host that is away again and says why, and shows nothing more of a session once its host
  ends the watch of someone it removed.
- **The app's own tests** (`apps/nsh/tests`: `pnpm test:client`, 391 tests headless on Native Shell's engine, and
  `pnpm test:client-tui`, 4 in a terminal), in CI's `client` job. They open the app through `TestApp.tsx` on a
  stand-in for its mesh (`tests/harness/mesh.ts`): a device that is somebody's, whose door answers each name with
  what the test lists, and whose watch of a session is the view that list gives, read again after each thing the
  app does to the session. So they check the screens against the door's names and shapes, and not the door, which
  is `tests/mesh-app.test.ts`'s. The first screen is among them: a device that is nobody's asks for a code and is
  enrolled by one; other text and an invitation to a workspace are refused as codes; a link with a code asks first;
  a person is founded only when asked twice, and the recovery code shows until the device forgets it; a browser is
  told its seven days and founds nobody; a removed device says so; and a mesh that can't be reached says why and
  tries again. An invitation's link joins a workspace by its code. The tests of screens that are gone went with
  them: signing in and out, a new GitHub account, the password, signing an app in, connecting GitHub, the server
  switch, a deleted workspace's page, a shared session's link, and the three of push that asked a Pikibun server.
- **The web build, in CI** (`scripts/web-smoke.ts`, `pnpm test:client-web`, in the `mesh-wasm` job, where iroh for a
  browser is compiled), in the runner's Chrome against `tests/helpers/mesh-web-stand.ts`: a host as
  `pikibun connect` starts it, behind iroh's relay on the same computer, and the built site served as plain files
  with a `mesh.json` and a Content-Security-Policy that names the relay (`script-src 'self' 'wasm-unsafe-eval'`,
  `connect-src` with the relay's `http://` and `ws://` addresses, `img-src 'self' blob: data:`). The page asks whose
  device it is; a link (`#/enrol/…`) enrols it as a `browser` device, which the host's person's log then lists,
  and the person's workspace shows; settings follow the address and Back leaves them; You › Devices lists the
  host among the person's devices; the page opened again is the same device; a session started from the page runs
  on the host and its model's answer arrives by the watch; files picked and dropped are attached; the service
  worker is served; and the browser reports no error and no violation of the policy. Run on a developer's computer
  in headless Chromium 158 as well.
- **By hand, once**, before that script: the page listed the workspace's members, showed an invitation with its
  code, link and QR code, and a page whose stored logs named a host and a relay that were gone said that no host
  takes sessions, and went on.
- `nsh check` and the repository's `tsc` pass.

### Not checked, not built

- **The door under the app's screens.** The app's tests stand in for the mesh above the door, so no test runs a
  screen against a real host but the web build's, which goes through enrolling, the home, You › Devices and one
  session.
- **The app against a Pikibun server on a developer's computer** (`pnpm test:client-live`, `pnpm dev:native`) is
  deleted. `pnpm dev:host` starts a host to point a development build at.
- **Tests that went with no replacement**: desktop notifications fed by a Pikibun server's events, an MCP server's
  sign-in opened from the app, and two of a host that is off. What they covered waits with the names the door says
  wait. The panel's video from a session's media is checked below the screens instead (`tests/mesh-media.test.ts`):
  the door reads it from a real host, and no player in a window plays it. Off the web the app hands the player a
  file it wrote from that blob, as no native player plays the engine's `blob:` URLs
  ([upstream workarounds](upstream-workarounds.md)); the headless test checks the file and its URL only.
- **The page's policy against iroh's public relays**, whose names end in a dot
  ([relays a browser can use](mesh-browser.md#relays-a-browser-can-use)): the policy was tried with a relay on
  the same computer only.
- **The app itself in a window, on a phone, or on any system but Linux.** There it was built and, for the terminal
  app, started; nothing enrolled it. [The module's own proof](mesh-native.md#what-was-run-and-where) ran on more.
- **The session list's hosts.** A host that can't be reached is named where a new session chooses its host and
  under Machines, not yet in the list beside its workspace's sessions.
- **Screens that still ask for what is gone or waits** show the door's sentence as an error where their content
  was, rather than one calm line: a host's admins and extensions, a workspace's database, memory, build caches and
  schedules, and the session panel's Review tab. None of those screens was removed.
- **Screens the door now answers with less than they were written for**: a workspace's Sources and MCP servers, a
  person's document accounts and MCP connections, and a session's backups and its move to another host. Each was
  checked at the door (`tests/mesh-documents.test.ts`, `tests/mesh-mcp.test.ts`, `tests/mesh-moves.test.ts`) and
  none was driven in the app. A workspace's skills and plugins, a person's GitHub claim and the hosts their tokens
  serve their sessions on have names at the door and no screen.
- **The pages this branch gave an answer after the app was written** (a host's configuration, models and host
  command access, a session's Schedules tab and connections, forking, sessions on the host, Local hosts) were
  checked at the door (`tests/mesh-app.test.ts`) and, for Local hosts and a host that is off, in the app's own
  tests on a stand-in. No screen of them was driven against a real host.
- **Recovering by the recovery code** alone on the first screen. `AppMesh` has it; no screen asks for the code, the
  person's ID and a host's address. Restoring from a backup, which holds all three, is on the first screen
  ([part 7c](mesh-preferences.md#restoring-one-on-the-first-screen)).
- **A person's name beside their ID.** Screens that showed `@username` show a person's name, or the first
  characters of their ID where they have none.
- **Two computers, a relay on the internet, Firefox and Safari.**
- `apps/nsh/README.md` still describes signing in, servers and self hosting.
