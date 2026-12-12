# HTTP APIs as workspace tools

> **From before the mesh.** This note describes Pikibun with a Pikibun server. [Pikibun as a mesh](mesh.md) replaces that server, and [what went with it](mesh.md#what-went-with-the-pikibun-server) says what of this is gone. What a host itself does, in its sandbox and with its sessions, is as described here unless a mesh note says otherwise.

A workspace's remote MCP servers ([extension-planes.md](extension-planes.md), "Phase 3 as built") give sessions tools
whose credentials stay in the Pikibun server's vault. Many services people want to share that way have no MCP server
Pikibun can use, only an HTTP API with an API key: Tripo's 3D generation API, whose hosted MCP server signs in only with
OAuth clients Tripo registered itself, is the case that asked for this. Running the vendor's local MCP program
(`tripo-cli mcp`) on the Pikibun server would put third-party npm code next to every workspace's secrets, and running it
on a host puts the key where that host's sessions can read it. The plan for the Pikibun server plane already named
"HTTP tool integrations"; this is them.

## The model

An HTTP API is a workspace server of a second kind, `kind = 'http'` on `workspace_mcp_servers`, beside `kind = 'mcp'`
(every server before this one). Everything that isn't about how a tool is called stays the remote MCP server's:

- the prefix, name, `https://` address, up to 8 headers kept encrypted with `VAULT_KEY` and shown only by name, and the
  rule that a change of address must give its headers again ("Headers belong to the address they were given for",
  [security-rationale.md](security-rationale.md));
- whose sign-in it calls with (`signInAs`) and members' own connections ([connections.md](connections.md));
- which tools are on and which are read-only (`offTools`, `readOnlyTools`), decided by the workspace's owners and admins;
- how tools reach sessions: brokered definitions named `<prefix>_<tool>`, routed to `mcp/<prefix>/<key>`, so hosts need
  no new connector: a current connector already offers them and forwards their calls;
- the call route's checks (the requester's write permission, the session's host, a live run admission, `piki:remote-mcp`
  on, the tool still there and on, read-only tools only for Read-only messages), argument validation against the
  schema on the Pikibun server, and the `workspace.mcp.called` audit;
- the public-only transport: no private, loopback, link-local or tailnet address, checked as it connects, no redirect,
  at most 8 requests at once to one origin and 64 in all.

What differs is where the tools come from and what a call sends. An MCP server lists its own tools; an HTTP API's are a
**definition** its owners and admins write (or take from a preset), kept in `definition_json`, which isn't secret and is
shown to them. Saving the definition is what lists its tools: Pikibun sends nothing to the API to list them, so
**List tools again** only reads the definition again.

## The definition

```json
{
  "headers": { "X-Api-Version": "3" },
  "tools": [
    { "name": "get_task", "description": "Read a task.", "method": "GET", "path": "/tasks/{task_id}", "readOnly": true,
      "inputSchema": { "type": "object", "properties": { "task_id": { "type": "string" } }, "required": ["task_id"] } },
    { "name": "text_to_model", "description": "Start a model from a prompt.", "method": "POST", "path": "/generation/text-to-model",
      "inputSchema": { "type": "object", "properties": { "prompt": { "type": "string" } }, "required": ["prompt"] } }
  ]
}
```

- **`tools`**: 1 to 256 tools, each with a `name` (the same characters an MCP tool's may have), a `description`, a
  `method` (`GET`, `POST`, `PUT`, `PATCH` or `DELETE`), a `path` below the API's address and an `inputSchema` whose root
  is an object, fitted to the bounds every remote tool's schema is. Names are unique. `readOnly: true` marks the tool
  read-only when the API is added, or when a later definition first lists it; after that the workspace's checkbox
  decides, as for any remote tool, until a definition changes the tool's method or path, or drops its `readOnly`: then
  it is a different call under the same name, and takes its mark from the new definition again (review of #582), so a
  `GET` marked read-only that becomes a `DELETE` no longer runs in Read-only messages. A tool a definition no longer
  lists loses its mark, so one that comes back later is a new tool, read-only only if marked so.
- **Arguments go where the method puts them.** A `{name}` in the path takes that argument, which must be a string,
  number or boolean, and is percent-encoded as one path segment. For `GET` and `DELETE` every other argument goes in the
  query string. For `POST`, `PUT` and `PATCH` the arguments a tool lists in `query` go in the query string, and the
  rest form one JSON object as the body; a tool that names a `body` argument sends that argument's value as the whole
  body instead (an API that takes a JSON array, say). In the query string an array repeats its name, an object is sent
  as JSON, and a scalar as text.
- **`headers`**: up to 8 fixed headers sent with every request (a version header, say). They are part of the definition,
  shown to the workspace's members, never secret: secrets go in the API's own encrypted headers, which win over these.
  The same header names are refused as for a server's headers, `Content-Type` and `Accept` among them, which Pikibun
  sets, and so are names that look like they hold credentials: any with `auth`, `token`, `secret`, `password`,
  `cookie` or `session` in it, and `X-API-Key`, `API-Key` and `apikey`.
- **Bounds**: a definition of at most 512 KB, a path of at most 512 characters, 32 query names a tool.

A definition is checked whole when it is saved and refused with the first problem found, rather than fitted the way an
MCP server's list is: it is the workspace's own text, and a tool silently left out is harder to find than an error.

## What a call sends, and where

The request's address is the API's address with the tool's path after it, and it must stay there: Pikibun builds it,
parses it, and refuses the call unless the parsed address has the API's origin and exactly the path it built (so no
`..` or `.` segment, encoded or not, and no argument that is one, moves it), under the API's own path. The API's address
takes no query string or fragment. So the headers kept for an API only ever go to addresses under it, whatever a
definition or a model's arguments say, and the definition, which owners and admins may change without giving the
headers again, can't send them anywhere else: changing where they go is changing the address, which needs the headers
again.

The request carries the definition's fixed headers, then the API's own headers (or the requester's connection's, as
`signInAs` chooses), `Accept: application/json, */*;q=0.5`, and `Content-Type: application/json` with a body. It has the
remote MCP call's limits: one 60-second deadline, an answer of at most 1 MB, no redirect followed.

## What the model reads

The answer's status and body, as text: `HTTP 200` and the body for a success, and for any other status the same marked
as an error, so the model reads the API's own explanation (a missing parameter, too few credits) rather than Pikibun's
guess. A body whose type isn't text (`text/*`, JSON, XML, YAML, a form, or no type at all) is left out and described by
its type and size. The text is cut at 64 KB like any remote tool's. Arguments that can't be placed (a path argument
that is missing, an object, `.` or `..`) give an error result that says so, and nothing is sent. A call that couldn't be
made at all (no answer in time, an address that isn't public) fails as a remote MCP call does.

## Members' own connections

An HTTP API may sign in with each member's own connection, as an MCP server may. A connection is matched to a
workspace's server by its address. A connection can't be checked by listing tools the way an MCP server's is, since an
HTTP API has no list of tools to ask for: a connection whose address is an HTTP API's in a workspace its member belongs
to isn't listed, has no error, and never writes a tool list over a workspace's. A connection shared with a whole
workspace still becomes an MCP server; an HTTP API is added by an owner or admin, who can then let members bring their
own connections to it.

## Presets

`packages/shared/src/http-api-presets.ts` holds definitions the settings page offers ready-made, which become an
ordinary definition when added (Pikibun keeps no link to the preset, so a later change to a preset changes no
workspace). The first is **Tripo** (`https://openapi.tripo3d.ai/v3`, `Authorization: Bearer tsk_...`): text, image and
multiview to model, text and image to image, texture, convert, rig check, rig, retarget, and the read-only task,
task list and balance tools. Its descriptions say what each costs and that generation runs as a task the model
polls with `get_task`. Its generation and processing tools leave `additionalProperties` open, so options Tripo adds
reach its API without a new preset.

## What isn't here

- **OAuth for HTTP APIs.** Their sign-in is a header: a token, a username and password, a custom header, or none.
  Signing in with OAuth is refused (`http_api_oauth`): an API with no MCP authorization metadata has nothing for
  Pikibun's MCP authorization client to find.
- **Files from a session.** A tool's arguments are JSON. An API that takes an uploaded file (multipart) is reached
  through what it offers instead: a public URL, a token from an earlier call, or a task's output.
- **A vendor's own sign-in flow.** Tripo's CLI gets its key with a device code; here the key is made in Tripo's console
  and pasted once as the API's token, which Pikibun then keeps.
