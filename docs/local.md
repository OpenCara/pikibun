# Moving from a Pikibun server

Pikibun had a server: one you ran for a team, or one `pikibun serve` ran on your own computer. It has none now ([how it works](how-it-works.md)). A workspace moves over through a file, its sessions are already on their hosts, and nothing else of the server is read. This release has no `pikibun serve`: the command says so and stops.

## Before you update

Export with the **last release that has the server**, while its database is still there. A server of this release refuses `--mesh-export`, and `pikibun serve` is gone from this release's `pikibun`.

```sh
node dist/server/main.js --mesh-export /data/mesh-export          # a Pikibun server
docker compose exec pikibun node dist/server/main.js --mesh-export /data/mesh-export
npx pikibun@<last version with serve> serve --mesh-export ./mesh-export   # a Pikibun on your own computer
```

It writes `workspace-<workspace ID>.json` for each workspace, private ones included, with its members, their roles and its settings, and no credential ([what a file holds](design/workspace-export.md)).

## Importing a workspace

On a host of this release (`pikibun connect`, see [Hosts](hosts.md)):

```sh
pikibun mesh import ./mesh-export/workspace-ID.json
```

- **Whoever imports founds the workspace**, as its first owner, and is recorded as the member of the file who was its owner there (`--as WHO` says another, `--as none` nobody).
- **It carries what the mesh has a place for**: the network policy, the repositories, the extensions, the tool groups, and the settings for transcripts, attached files, the sessions that sessions start, packing and prompt cache warming. The command lists what it carried and what it left, and keeps the file beside the host's logs. Extensions other than Pikibun's own and those a new workspace turns on itself come turned off, since anyone can change the file: the command lists them, and `pikibun mesh accept WORKSPACE NAME` turns on each one you trust. [What went with the server](design/mesh.md#what-went-with-the-pikibun-server) says what has no place: document sources, remote MCP servers, the database, memory, build caches and schedules among them.
- **Its members join by a code each.** A member of the server has no identity here until their own host or app makes one. `pikibun mesh invite WORKSPACE --member WHO` shows a code for one of the file's members, with the role they had, and records who they became when it is used; `pikibun mesh imported WORKSPACE` lists who became whom.
- **No token moved.** Each person gives their own host their tokens again: `pikibun mesh credential github.com`.

## The sessions

A host that served the Pikibun server still has that server's sessions, in its state directory: the previous version left them there, and nobody reaches them over Pikibun's network until they are brought into a workspace. There are two ways.

### Your own sessions, into a workspace you choose

The sessions you owned on the Pikibun server, on a host that is yours, are yours to bring into any workspace you start sessions in, whichever workspace they were in there, and with nothing imported first. In the app, open **Settings → Hosts → your host → Sessions from the previous version**, which shows while the host is connected and has some: it lists what the previous version left on the host, with the reason beside each one that stays. Choose sessions (**From workspace** narrows the list to one of the Pikibun server's workspaces, and **Choose all** takes every one shown that can be brought), choose the workspace in **Bring into**, and **Bring**. On the host:

```sh
pikibun mesh bring                            # what the previous version left here, and which are yours to bring
pikibun mesh bring WORKSPACE SESSION...       # bring those, by their ID or its start, while the host runs
pikibun mesh bring WORKSPACE --all            # bring every one that can be
```

- A session brought keeps its ID, its conversation, its files, its model and where it runs (the sandbox, or the host in the folder it had), and is yours in that workspace, whose members reach it as far as their roles allow. It commits as any session of the mesh does, and loses its session roles and the schedules the Pikibun server kept for it.
- **Only your own.** A session that was another member's on the Pikibun server stays, even on your host: it goes to the person they became, below, once its workspace is imported. A session that is working (or was when the previous version stopped: let it finish there first), whose model the host no longer offers, a portable one, and one whose ID the host already has stay too, each with its reason.
- Only the host's own person lists and brings them: the app asks the host, which answers its person's devices alone.

### Every member's, once the workspace is imported

Once the workspace is imported and its members recorded:

```sh
pikibun mesh adopt                    # this host's sessions a Pikibun server made, by workspace
pikibun mesh adopt WORKSPACE          # whom each would be given to
pikibun mesh adopt WORKSPACE --give   # give them, while the host runs
```

- Each session goes to the person its owner there became, with its conversation and files. One nobody is recorded for, one that is working, and one whose model the host no longer offers stay, each with its reason; run the command again when that changed.
- A given session keeps its tools but the one that read document sources, and loses its session roles and the schedules the server kept for it.
- Each host gives the sessions on it, when its own person runs the command. The sessions `pikibun serve` kept for you alone, in `~/.local/share/pikibun/server`, aren't read: nothing brings them over.

[How it works, and what it doesn't protect against](design/mesh-host-alone.md).
