# Collaborating on a session

> **Not rewritten for the mesh.** This page describes Pikibun with a Pikibun server, which this branch [replaces with a network of peers](./design/mesh.md). Where it speaks of signing in, pairing, the server or its settings, read [How it works](./how-it-works.md), [Hosts](./hosts.md) and [what went with the server](./design/mesh.md#what-went-with-the-pikibun-server) instead.

A session is a chat that can be shared. Teammates watch it live, ask side questions, and send messages that drive the work. Each person gets only what their session role, given by the session's owner, and their workspace role allow. Everything still runs as the session owner, whoever sends the message.

A typical day, with Alice's shared host from [Sharing a host](hosts.md#sharing-a-host):

```mermaid
sequenceDiagram
    autonumber
    actor Alice as Alice (host owner)
    actor Bob as Bob (session owner)
    actor Carol as Carol (session admin)
    actor Dan as Dan (session member)
    participant P as Pikibun
    participant H as Alice's host (Pi + subscription)

    Alice->>P: Share host with workspace
    Bob->>P: Start session on Alice's host: "Fix the login redirect"
    P->>H: Run the message as Bob, with Bob's Git account
    H-->>P: Agent edits code, asks to push fix/login
    P-->>Carol: The push to fix/login, in the transcript
    P->>H: Push exactly that commit
    Dan->>P: Side ask: "Why does it redirect after refresh?"
    P->>H: Answer in a separate read-only thread
    H-->>Dan: Answer (the shared work is unchanged)
    Bob->>P: Create share link
    P-->>Bob: Read-only link for anyone, no sign-in needed
```

## Visibility and session roles

- Every session can be viewed by every member of its workspace: prompts, output, tool output, repository content shown in the transcript, and side asks. Collaborators and admins can also send it messages. There are no private sessions: for work nobody else should see, use your [private workspace](workspaces.md#your-private-workspace), which nobody else can join. Sessions made private before private sessions were removed became visible to their workspace's members.
- Session roles (**Details → People → Session roles**) give a workspace member one of four tiers of access to one session, named after the workspace roles. Each tier includes everything in the tiers below it. You can only give a tier whose permissions you hold, and the owner's own access can't be changed. A workspace viewer can only be a session viewer. Removing someone's session role doesn't take away what their workspace role gives them (viewing, and for collaborators and admins messaging).

| Session role | Permissions | Allows |
|---|---|---|
| **Viewer** | `read` | Viewing the session, its side asks and activity |
| **Member** | `read`, `ask` | Also sending side asks |
| **Collaborator** | `read`, `ask`, `write` | Also sending shared messages, stopping work and requesting operations |
| **Admin** | `read`, `ask`, `write`, `approve`, `manage` | Also managing who has a session role |

The API takes a tier (`POST /api/sessions/:id/grants` with `{ userId, role }`) or, as before, an explicit permission list (`{ userId, permissions }`). A grant that matches no tier, such as one made before tiers existed, shows as **Custom** until someone chooses a tier for it.

Only the session's owner can restart it, create its share link, back it up, restore or move it, schedule prompts, and let content pass between it and sessions other people read. Anyone who reads it can [export it](hosts.md#exports). Nobody approves its tool calls: whoever may send it messages runs its tools, as its owner, but only those both the owner's tool group and their own have (see [What a session may do](approvals.md)), so a message can't borrow the owner's tools. Its owner and the workspace's owner and admins rename, archive and unarchive it, change its tool output, and turn off its share link (see [Managing every session](workspaces.md#managing-every-session)).

## Share links

The owner can share a session by link (**Details → People → Create link**). Anyone who has the link can follow the shared conversation read-only, without signing in, with the session's title and the owner's display name. They see nothing else: no side asks, senders, host, workspace or repositories. **Turn off** (the owner, or the workspace's owner or an admin) stops the link at once, and turning sharing on again issues a new one; archived sessions can't get a new link. The token is carried only in the URL fragment (`#/shared/…`) and an `X-Share-Token` header, never in a request path, and the link pages read only `GET /api/shared` and `GET /api/shared/view`.

## Transcript size

A session's transcript comes from its host, which always sends Pikibun the whole conversation, compressed. Two settings make what reaches each viewer smaller. Both change only what Pikibun shows, so they work with every connector version:

- **Full tool output** (**Details → Transcript**, the session's owner, or the workspace's owner or an admin; `PATCH /api/sessions/:id` with `{"toolOutput": "brief"}` or `"full"`) is on by default. A workspace's owners and admins choose what new sessions there start with (**Settings → Workspaces →** the workspace **→ Sessions → Transcripts → Full tool output**; `PUT /api/workspaces/:id/transcripts` with `{"toolOutput": "brief"}` or `"full"`); changing it leaves existing sessions as they are, and a session moved to another host or restored from a backup keeps its source's. Turned off, each tool result shows only the line that says what came of it (up to 200 characters), on its tool call's row in the transcript (see [Tool calls](sessions.md#tool-calls)): a command's last line of output, the lines a read got, the matches a search found, or the first line of other output; a call that failed stays marked. Long tool calls, such as a file the agent writes, keep each argument's first 100 characters, or, where that is still long, their first 200 characters. Tool output is most of a typical transcript, so long sessions then load roughly half as much. It applies to everyone viewing the session, its share link included. A shortened row says how many lines and characters the full output has; the host keeps all of it, and the agent still sees all of it. Secrets are hidden before anything is shortened.
- **Latest messages first** (**Settings → Workspaces →** the workspace **→ Sessions → Transcripts**, owners and admins; `PUT /api/workspaces/:id/transcripts` with `{"paging": true}`; either setting may be sent alone, and one left out keeps its value) is off by default. Turned on, a session opens with only the newest 50 entries of each conversation. Earlier ones load 50 at a time as you scroll up, or with **Show earlier messages** at the top (`GET /api/sessions/:id/entries?conversation=…&before=…&limit=…`, up to 200). Entries you've already seen stay in place while new ones arrive. Your browser's find on the page only searches what has loaded. Share links aren't paged: they show the whole shared conversation.

Open sessions pick up either change within a few seconds.

## Hidden secrets

Everything Pikibun shows people (transcripts and tool output, in every session view and share link) has values that look like secrets replaced by `[redacted]`, for everyone including the session's owner. That covers well-known token formats, private keys, the values of password-, secret-, token- and key-named settings, and credentials in URLs, Authorization headers, `curl -u` and `.netrc`. The agent and the host still see the real values, and an approved operation runs with them. In commands only single words are ever hidden, so an approver always sees what a command does, and an approval that holds a hidden value says so. Detection is pattern-based, so other sensitive text can still show; backups keep the real transcript.
