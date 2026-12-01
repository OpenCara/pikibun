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
- **It carries what the mesh has a place for**: the network policy, the repositories, the extensions, the tool groups, and the settings for transcripts, attached files, the sessions that sessions start, packing and prompt cache warming. The command lists what it carried and what it left, and keeps the file beside the host's logs. [What went with the server](design/mesh.md#what-went-with-the-pikibun-server) says what has no place: document sources, remote MCP servers, the database, memory, build caches and schedules among them.
- **Its members join by a code each.** A member of the server has no identity here until their own host or app makes one. `pikibun mesh invite WORKSPACE --member WHO` shows a code for one of the file's members, with the role they had, and records who they became when it is used; `pikibun mesh imported WORKSPACE` lists who became whom.
- **No token moved.** Each person gives their own host their tokens again: `pikibun mesh credential github.com`.

## The sessions

A host that served the Pikibun server still has that server's sessions, in its state directory. Once the workspace is imported and its members recorded:

```sh
pikibun mesh adopt                    # this host's sessions a Pikibun server made, by workspace
pikibun mesh adopt WORKSPACE          # whom each would be given to
pikibun mesh adopt WORKSPACE --give   # give them, while the host runs
```

- Each session goes to the person its owner there became, with its conversation and files. One nobody is recorded for, one that is working, and one whose model the host no longer offers stay, each with its reason; run the command again when that changed.
- A given session keeps its tools but the one that read document sources, and loses its session roles and the schedules the server kept for it.
- Each host gives the sessions on it, when its own person runs the command. The sessions `pikibun serve` kept for you alone, in `~/.local/share/pikibun/server`, aren't read: nothing brings them over.

[How it works, and what it doesn't protect against](design/mesh-host-alone.md).
