# Collaborating on a session

A session is a chat that can be shared. Teammates watch it live, ask side questions, and send messages that drive the work. Each person gets only what their session role, given by the session's owner, and their workspace role allow. Everything still runs as the session owner, whoever sends the message. The session's host answers each of them itself, from its own copy of the workspace's log and the session roles it keeps. While that host is off, nobody reads the session or sends it anything (see [How it works](how-it-works.md)).

A typical day, with Alice's shared host from [Sharing a host](hosts.md#sharing-a-host):

```mermaid
sequenceDiagram
    autonumber
    actor Alice as Alice (host owner)
    actor Bob as Bob (session owner)
    actor Carol as Carol (session admin)
    actor Dan as Dan (session member)
    participant H as Alice's host (Pi + subscription)
    participant B as Bob's host (Bob's Git token)

    Alice->>H: Share host with workspace
    Bob->>H: Start session: "Fix the login redirect"
    H->>H: Run the message as Bob
    H->>B: The agent pushes the session's branch: ask Bob's host
    B-->>H: Pushed with Bob's token, which stays on Bob's host
    H-->>Carol: The push of the session's branch, in the transcript
    Dan->>H: Side ask: "Why does it redirect after refresh?"
    H-->>Dan: Answer in a separate read-only thread (the shared work is unchanged)
    Bob->>H: Create share link
    H-->>Bob: Read-only link for anyone, answered by Alice's host
```

Nothing stands between these people and Alice's host: each device reaches it directly, or through a relay that sees who talks to whom and never what. Bob's Git token stays on Bob's own host, which pushes for his session on Alice's host once he says it may (`pikibun mesh serve HOST`, or **Trust with my account** on that host under **Settings → Hosts → Shared with you**). Without that, the push needs an account a member lent the workspace. See [Tokens for Git hosts](hosts.md#tokens-for-git-hosts).

## Visibility and session roles

- Every session can be viewed by every member of its workspace: prompts, output, tool output, repository content shown in the transcript, and side asks. Collaborators and admins can also send it messages. There are no private sessions in a workspace: for work nobody else should see, start a [personal session](workspaces.md#your-private-workspace), which is in no workspace; a host answers only your own devices about it.
- Session roles (**Details → People → Session roles**) give a workspace member one of four tiers of access to one session, named after the workspace roles. Each tier includes everything in the tiers below it. You can only give a tier whose permissions you hold, and the owner's own access can't be changed. A workspace viewer can only be a session viewer. Removing someone's session role doesn't take away what their workspace role gives them (viewing, and for collaborators and admins messaging). The session's host keeps its session roles, beside the session.

| Session role | Permissions | Allows |
|---|---|---|
| **Viewer** | `read` | Viewing the session, its side asks and activity |
| **Member** | `read`, `ask` | Also sending side asks |
| **Collaborator** | `read`, `ask`, `write` | Also sending shared messages, stopping work and requesting operations |
| **Admin** | `read`, `ask`, `write`, `approve`, `manage` | Also managing who has a session role |

Only the session's owner can restart it, create its share link, back it up, restore or move it, and schedule prompts. Anyone who reads it can [export it](hosts.md#exports). Nobody approves its tool calls: whoever may send it messages runs its tools, as its owner, but only those both the owner's tool group and their own have (see [What a session may do](approvals.md)), so a message can't borrow the owner's tools. Its owner and the workspace's owners and admins rename, archive and unarchive it, change its tool output, and turn off its share link (see [Managing every session](workspaces.md#managing-every-session)).

## Share links

The owner can share a session by link (**Details → People → Create link**). Anyone who has the link can follow the shared conversation read-only, with the session's title and the owner's display name, without being a member or enrolling a device. They see nothing else: no side asks, senders, workspace or repositories. The link opens a page on `https://pikibun.com` that asks the session's host itself, so it shows the conversation only while that host is on, and keeps trying while it is off. **Turn off** (the owner, or one of the workspace's owners or admins) stops the link at once, and turning sharing on again issues a new one; archived sessions can't get a new link. The link holds where the host is reached, the session's ID and a secret the host keeps beside the session's roles. All of it sits only in the URL fragment (`#/shared/…`), which a browser keeps to itself when it loads the page.

## Transcript size

A session's transcript comes from its host, which shapes what it sends each viewer: it hides what looks like a secret, sends the latest entries first, and shortens tool output where the session shows brief tool output. The host keeps the whole conversation either way.

- **Full tool output** (**Details → Transcript**, the session's owner, or one of the workspace's owners or admins) is on by default. A workspace's owners and admins choose what new sessions there start with (**Settings → Workspaces →** the workspace **→ Sessions → Transcripts → Full tool output**), a setting in the workspace's log that a host reads when it makes a session. Changing it leaves existing sessions as they are; a session moved to another host or restored from a backup starts with the workspace's setting, as a new one does. Turned off, each tool result shows only the line that says what came of it (up to 200 characters), on its tool call's row in the transcript (see [Tool calls](sessions.md#tool-calls)): a command's last line of output, the lines a read got, the matches a search found, or the first line of other output; a call that failed stays marked. Long tool calls, such as a file the agent writes, keep each argument's first 100 characters, or, where that is still long, their first 200 characters. Tool output is most of a typical transcript, so long sessions then load roughly half as much. It applies to everyone viewing the session, its share link included. A shortened row says how many lines and characters the full output has; the host keeps all of it, and the agent still sees all of it. Secrets are hidden before anything is shortened.
- **Latest messages first** is always on: a session opens with only the newest 50 entries of each conversation, since a whole transcript may not fit one answer of its host. Earlier ones load 50 at a time as you scroll up, or with **Show earlier messages** at the top (a host sends at most 200 in one answer). Entries you've already seen stay in place while new ones arrive. Your browser's find on the page only searches what has loaded. The workspace's **Sessions → Transcripts → Latest messages first** shows it on, and turning it off is refused. Share links aren't paged: they show the whole shared conversation.

Open sessions pick up a change of tool output within a few seconds.

## Hidden secrets

Everything Pikibun shows people (transcripts and tool output, in every session view and share link) has values that look like secrets replaced by `[redacted]`, for everyone including the session's owner: the session's host replaces them before it sends anything. That covers well-known token formats, private keys, the values of password-, secret-, token- and key-named settings, and credentials in URLs, Authorization headers, `curl -u` and `.netrc`. The agent and the host still see the real values, and tool calls run with them. Detection is pattern-based, so other sensitive text can still show; backups keep the real transcript.
