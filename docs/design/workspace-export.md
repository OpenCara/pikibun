# A workspace's export for the mesh

Status: implemented on the Pikibun server (`apps/server/src/mesh-export.ts`, `--mesh-export`). What reads the file is
the mesh's side, on the cut-over's branch, and isn't on `main`.

## Why

Pikibun moves from its server to a mesh of peers in one step, and nothing of the Pikibun server stays to carry a
workspace over ([The cut-over](mesh.md#the-cut-over)). The owner decided that workspaces move through a file: the last
release of the Pikibun server writes one file for each workspace, with its members, their roles and its settings, and
the mesh reads that file and nothing else. This note says what the file holds, so that the mesh's later steps can
read each part of it.

## The file

A file is the JSON of one `WorkspaceExport` (`packages/shared/src/workspace-export.ts`, which the cut-over's branch has
byte for byte), and `parseWorkspaceExport` there is what decides whether a file is one:

| Field | What it is |
|---|---|
| `format` | `pikibun-workspace-export-v1` |
| `exportedAt` | When it was written, in UTC with milliseconds |
| `server` | The origin of the Pikibun server it came from: `APP_ORIGIN`, or for `pikibun serve` the address it was shared at, else `http://127.0.0.1:<port>` |
| `workspace` | Its `id` and `name` |
| `members` | Each with `id`, `name`, `login` where the account has one, and `role`. The owner is first and is the only `owner`; the others follow in the order they joined |
| `settings` | What the Pikibun server keeps for the workspace, by [section](#the-sections) |

- **A member's `id`** is the account's user ID on the Pikibun server (`github:12345`, `password:alice`). Every other
  part of the file names people by the same ID.
- **A member's `login`** is the account's GitHub login, or its username on the Pikibun server where it has no GitHub
  login. `name` is its display name, or its login or ID where that is empty.
- **Names are made to fit.** The parser takes a name of one line, at most 100 characters for a workspace and 200 for
  a member, and the Pikibun server allows 200 for a workspace and line breaks in both. So control characters become
  spaces and a name that is too long is cut, and the command says which workspace's name it wrote differently.
- **A file is checked before it is written.** The command runs `parseWorkspaceExport` on the bytes it is about to
  write, and writes nothing for a workspace whose file would be refused, saying why: its members don't hold exactly
  one owner, a member's ID is longer than 128 characters (only a test account's can be), it has more than 5,000
  members, or the file would pass 16 MiB (it then names the largest section). A workspace with a row that can't be
  read, such as a setting that isn't the JSON it should be, is reported the same way, and the others are written.
- **It is written whole**, as `workspace-<id>.json`, readable by its owner alone (`0600`, in a directory made `0700`
  where the command makes it): to a temporary file first, then renamed, so a second export replaces a file and never
  leaves half of one.

## What every section follows

- **Never a secret.** The export reads no column that holds a token, a password or its hash, a key, a sign-in or
  anything the vault encrypts, and it needs no `VAULT_KEY`: it decrypts nothing. Where a row is a credential, the file
  says what it is for and whose it is: its provider, host, name and who connected it.
  `tests/mesh-export.test.ts` records every statement the export runs and fails if one names such a column, and
  fills those columns with marked values that must not reach a file.
- **What members wrote is exported as they wrote it.** The workspace's memory and instructions, a schedule's message,
  an extension's settings, a document's address: the Pikibun server shows these to every member and never treated
  them as secret, so a key someone put there is in the file. An address's query string is the exception, since some
  services take a key there: a remote MCP server's and a personal connection's are exported without it, with the
  names of its parameters (`queryNames`). A key in an address's path is exported with the address.
- **People are named by ID.** `userId` is the member an entry is about; `ownerId`, `createdBy`, `connectedBy`,
  `authorId`, `acceptedBy` and `by` say who owns or made something. What a member holds in the workspace (a grant on
  a host, a tool group, their GitHub reach, their models for auto mode, their consent to the session database, a
  personal connection, a host) is exported only for people in `members`. Who made something keeps their ID though
  they have left, so such an ID may be missing from `members`.
- **Settings are the ones in effect.** Where the Pikibun server keeps no row and applies a default (network access,
  transcripts, attachments, sub-task sessions, packing, prompt cache, each member's GitHub reach), the file has the
  default, so the reader needs none of the Pikibun server's.
- **Sessions are only named.** A schedule or a note names a session by its ID. Nothing of a session is exported: it is
  on its host.
- **Every section is always there**, empty where the workspace has nothing: `[]`, or `null` for `database`.

The sections' types are `WorkspaceExportSections` in `packages/shared/src/workspace-export-sections.ts`, which stays
with the mesh once the Pikibun server is gone.

## The sections

| Section | Holds | From |
|---|---|---|
| `workspace` | `createdAt`; `personal` (someone's [private workspace](../workspaces.md#your-private-workspace)); `deleted` (`at`, `by`) for one that was [deleted](../workspaces.md#deleting-a-workspace) | `workspaces`, `personal_workspaces`, `deleted_workspaces` |
| `accounts` | For each member, in the order of `members`: `userId`, `kind` (`github`, `password` or `test`), `username`, `githubLogin`, `joinedAt`, and `suspendedAt` where an administrator suspended the account | `workspace_members`, `users` |
| `hosts` | The hosts connected to the workspace whose owner is a member, without revoked or removed ones: `id`, `name`, `ownerId`, `shared` (other members may start sessions on it), and `grants` of host commands that haven't expired: `userId` (`null` for every member), `hostSessions`, `expiresAt`, `createdBy` | `connectors`, `connector_workspaces`, `connector_shares`, `connector_host_grants` |
| `models` | The models those hosts offer the workspace, and any with no host: `id`, `name`, `provider`, `modelId`, `hostId`, `available` (its host still offers it) | `models` |
| `repositories` | `id`, `provider`, `host`, `repositoryId`, `fullName`, `ref`, `private`, `forbidDefaultBranchPush`, `lfs`, `readAs` (`members`: each session owner's own account; `workspace`: the workspace's connection), `createdAt` | `workspace_repositories`, `repository_push_policies`, `repository_lfs_settings`, `source_read_settings` |
| `documents` | Document sources: `id`, `kind`, `itemId`, `itemType`, `title`, `url`, `readAs`, `createdBy`, `createdAt` | `document_sources`, `workspace_sources`, `source_read_settings` |
| `connections` | The workspace's own accounts at Git and document providers, without the credential or the username it signs in with: `id`, `family`, `provider`, `host`, `organization`, `name` (the account, as the provider named it), `createdBy`, `createdAt` | `workspace_connections` |
| `push-identities` | What pushes act as: `id`, `provider`, `host`, `scope`, `kind`, `config` (the identifiers the provider gave the app, such as a GitHub App's ID and slug or an OAuth client ID, which every member sees today), `status`, `createdBy`, `createdAt`. Never its private key, client secret or refresh token | `push_identities` |
| `database` | The session database, or `null`: `id`, `host`, `port`, `database`, `user`, `tls`, `caCertificate`, `automaticBackupMinutes`, `connectedBy`, `consents` (the members who agreed to their backups being saved there), `createdAt`. Never its password | `workspace_databases`, `workspace_database_consents` |
| `network` | `mode` (`off`, `allowlist` or `open`), `domains`, `packageRegistries` | `workspace_network_policies` |
| `github-reach` | For each member: `userId`, `anyRepository` | `member_github_reach` |
| `extensions` | In their order: `source`, `enabled`, `settings`, and `integrity` for a locked npm package. It is the list sessions get: Pikibun's session tools the workspace doesn't list are there, turned off, and a private workspace's own tools are on | `workspace_extensions` |
| `tool-groups` | `groups` (`id`, `name`, `tools`, by the names `packages/shared/src/tool-groups.ts` has today) and `members` (`userId`, `groupId`). A member without an entry has their role's tools | `workspace_tool_groups`, `workspace_member_tool_groups` |
| `mcp-servers` | Remote MCP servers and HTTP APIs: `id`, `kind` (`mcp` or `http`), `name`, `prefix`, `url`, `queryNames`, `enabled`, `signInAs`, `headerNames` (the names of the headers its sign-in sends, never their values), `oauth` (`by`, `at`) where someone signed the workspace in, `readOnlyTools`, `offTools`, `definition` (an HTTP API's tools), `shared` (`connectionId`, `userId`, `status`, `acceptedBy`, `acceptedAt`) for one a member shares from their own connection, `createdBy`, `createdAt` | `workspace_mcp_servers` |
| `mcp-connections` | Members' [personal connections](connections.md) that they brought to the workspace or share with it: `id`, `userId`, `name`, `url`, `queryNames`, `headerNames`, `oauth` (it is signed in with OAuth), `serverIds` (the server it is shared through, and the servers at its address that call with members' own sign-ins: a server whose `signInAs` is `workspace` uses nobody's connection, so one brought to such a server alone has none), `broughtAt` (`null` for one that is only shared), `createdAt` | `mcp_connections`, `mcp_connection_workspaces` |
| `schedules` | `id`, `name`, `cron`, `timeZone`, `content`, `readOnly`, `oneShot`, `enabled`, `ownerId` (whom a run acts as), `createdBy`, `sessionId` (the session each run wakes, or `null` for one that starts a session each run), `originSessionId` (the session it was made from, if any), `modelId` (one of `models`, unless that model's host has gone), `thinkingLevel`, `createdAt` | `schedules` |
| `memory` | `instructions`, `memory`, and the `notes` still waiting for an owner or admin: `id`, `authorId`, `sessionId`, `text`, `createdAt` | `workspace_memory`, `workspace_memory_notes` |
| `build-caches` | `name`, `env`, `writerGroups` (IDs of `tool-groups`) | `workspace_build_caches` |
| `auto-models` | A member's own choice of models for auto mode: `userId`, `models` (`provider/modelId`). A member without an entry lets it choose any | `member_auto_models` |
| `transcript` | `paging`, `toolOutput` | `workspace_transcript_settings` |
| `attachments` | `maxFileBytes` | `workspace_attachment_settings` |
| `child-sessions` | `childModels` (agents choose the models of the sessions they start) | `workspace_child_session_settings` |
| `packing` | `automatic` | `workspace_packing_settings` |
| `cache-warming` | `mode` | `workspace_cache_warming_settings` |

Two values are written by what they mean now, not as they are stored. A schedule's access is `readOnly`: the column
also tells `approval` from `auto`, which have run the same since approvals were removed. A host grant has no level
for the same reason.

## What is left out

| Left out | Why |
|---|---|
| Every credential: Git and document accounts, the GitHub sign-in, push identities' secrets, the session database's password, remote MCP headers and OAuth sign-ins, personal connections' | Secrets never enter the file. How each reaches a host its owner trusts is the mesh's to design ([step 6](mesh.md#the-cut-over)) |
| Sessions, their conversations, grants, backups, restores, moves, pushes, branches, share links, messages between sessions and side asks | Sessions are already on their hosts |
| The audit log | It is what happened, not a setting, and the mesh keeps its own record |
| Invite links and pending members | A link is a secret, and the mesh admits members by a code each |
| Each person's own things: profile, Git identity, environment variables, notification settings and devices, the order and hiding of workspaces in their sidebar, the hosts of other members they trust with their account, their identity's signed private-workspace settings | They are the person's, not the workspace's, and the file is a workspace's |
| A host's own configuration, its administrators, its disabled models and its installed extensions | They are the host owner's. A host is in the file only as what the workspace was connected to |
| Agent versions | The Pikibun server makes one for each session, as that session's record of its model and tools, and none of those names a workspace. Rows that do are from an earlier catalogue, which nothing but the dump reads |
| A remote MCP server's listed tools, a schedule's last and next run, settled memory notes, who last changed a setting and when | The first is listed again from the server; the rest is history |
| Columns whose value nothing uses any more (`workspace_network_policies.web_search`, `workspace_extensions.tools_mode`) | They decide nothing |

## Which workspaces

- **Private workspaces are exported like any other**, each with its one member and `personal: true`. Nothing in the
  Pikibun server gives a reason to leave them out: one has the same settings as a shared workspace.
- **A deleted workspace is left out when every workspace is exported**, and the command names the ones it left out.
  Naming one with `--workspace` exports it as it was: its members are the ones set aside when it was deleted
  (`deleted_workspace_members`), and `workspace.deleted` says when and by whom. So nothing comes back by itself, and
  nothing is lost for someone who wants it.

## The two commands

The file is written by whoever runs the Pikibun server, from its own command line, with no sign-in and no request to
a running Pikibun server: both commands read the database themselves and start nothing.

- **`node dist/server/main.js --mesh-export DIRECTORY`** is for a Pikibun server run from the image or from source. It
  reads the database `DATABASE_URL` names and takes `server` from `APP_ORIGIN`. Like the other maintenance commands
  it applies pending migrations first and takes no lock, so it runs beside the Pikibun server of the same release.
- **`pikibun serve --mesh-export DIRECTORY`** is for a Pikibun on someone's own computer, whose database is in its
  state directory. It tries the state directory's lease first. With the lease, no Pikibun runs from there, and it
  applies pending migrations as a start would. Where the lease is held, one is running: the command reads beside it
  and applies nothing, and where migrations are pending it stops and says so. Where the lease can't be tried at all
  (no `flock` or `lockf`), it stops, as `pikibun serve` does: it can't tell which of the two it is. The `pikibun` someone runs from npm can be newer
  than the Pikibun their desktop app is running, and updating that one's data under it would change tables it is
  using.
- **`--workspace ID`** writes one workspace with either. Neither records anything in the audit log, as the operator's
  dump doesn't.

## Not the dump

`--dump-workspace` and a workspace's **Data export** write another document: its sessions' records and history, for
its session database (`apps/server/src/data-export.ts`). Both documents carry the same `format` string,
`pikibun-workspace-export-v1`, so the string doesn't tell them apart; their fields do. The mesh's file has `server`
and `settings`, and the dump has `exportedBy` and `sessions`. `--import-dump` and **Import dump** refuse the mesh's
file by those fields (`dumpWorkspaceId`), and `parseWorkspaceExport` refuses a dump, which has no `server`.

## What was checked

`tests/mesh-export.test.ts` exports a database with every section filled and compares each with what was put in,
passes every file through `parseWorkspaceExport`, and runs the Pikibun server's entry point and `pikibun serve` with
the option, beside a database that is locked as a running Pikibun server locks it. It writes the same files from
SQLite and from Postgres, the latter only where `TEST_DATABASE_URL` names a Postgres, as in CI. The bundled
`dist/server/main.js` wrote a file once by hand, outside a container. Not run: `pikibun serve --mesh-export` where the
state directory's lease can't be tried. No file was read by the mesh's own import, which isn't on `main`.
