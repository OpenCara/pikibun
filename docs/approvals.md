# What a session may do

Nobody approves a session's tool calls one by one. A call either runs at once, as the session's owner, or is refused with a reason the agent reads, and the conversation shows both. The session's host decides each call itself, from its own copy of the workspace's log and the grants it keeps (see [How it works](how-it-works.md)). Earlier versions asked people to approve commands, pushes and GitHub effects on cards; those cards, **Auto-approve**, **Always approve** and permission requests are gone.

## The rules

| What | When it runs |
|---|---|
| A tool of the session | When it is among the tools of both the session owner's [tool group](workspaces.md#tool-groups) and the group of the person who sent the message, for anyone who may send the session messages. Nobody borrows the owner's tools: a collaborator's message to an admin's session doesn't merge pull requests. Anything else is refused, whoever asks. |
| Anything that changes something (writing files, commands, commits, pushes, GitHub comments, issues and merges, schedules, messages to other sessions) | Never in a **Read only** message. Read only is the one access a message chooses: everything else acts. |
| Anything that runs on the host's own machine, outside the sandbox: every command of an [unsandboxed host](hosts.md#running-without-the-sandbox) or of a session run directly on its host, commands without the host's [resource limits](hosts.md#the-sandbox) in someone else's session, and the tunnel | Only in sessions of the host's owner and of members they [granted host commands](hosts.md#host-commands-for-other-members), for messages of theirs. Everyone else is refused. |
| An [extension's](extensions.md) tool | Where the workspace has the extension on. In a sandboxed session on a Linux or macOS host, an installed extension's tools run in the sandbox, for whoever the session's [commands](hosts.md#the-sandbox) run for. Every other extension tool is a [host command](host-commands.md): it runs for the host's owner and members they granted host commands, and for nobody else. |

A refused call ran nothing; the agent is told why, and can say so. The session's host records every call that ran under the person whose message made it, with its outcome.

The consent a session's owner gave for content from sessions other people read (**Details → People → Content from sessions other people read**) is gone. Every member of a workspace reads all of its sessions, so an agent's [sessions tool](sessions.md#working-across-sessions) reads and writes other sessions with the permissions of the person whose message it works on, and asks for nothing more. The row still shows in the app, and its switch is refused.
