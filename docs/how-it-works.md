# How it works

```text
 an app or a browser ──iroh──▶ a member's host ◀──iroh──▶ another member's host
 (one of your devices)         (pikibun connect + Pi)      (keeps the same logs)
```

- There is **no server**. Hosts and clients (the apps and browsers) are peers of one network, carried by [iroh](https://www.iroh.computer): each has a key, and reaches the others by it, directly where their networks allow and through a relay otherwise. A relay sees who talks to whom, never what.
- **You are your devices.** A log that your devices sign says which keys are yours, your name, and where your hosts are reached. A device joins by a code from one that is already yours; a recovery code, made once, outranks them all.
- **A workspace is a log too**, which its members' devices sign: its members and their roles, its repositories and network policy, its tool groups, and what members offer it (a host to run sessions on, a credential, an extension) with what its owners and admins answered. Every member's host keeps a copy.
- A **host** runs the agents and decides everything about its sessions from its own copy of the logs, at each request and each tool call: which device asks, whose it is, and what that person's role allows. Pi's configuration and model credentials, each session's files and its conversation stay there. While a host is off, its sessions can't be read and no work runs on them.
- A change reaches the hosts that are up at once, and a host that was off when it next syncs. Until then it decides from what it knew: a removed member keeps what they had on a host that hasn't heard ([what that means](design/mesh.md#what-it-doesnt-protect-against)).
- One app, written on Native Shell, runs on the web and as the desktop and phone apps (see [the apps](apps.md)). It keeps your logs, and asks hosts for sessions.

| Concept | What it is |
|---|---|
| Person | You: the set of your devices, by a log they sign. |
| Peer | Any device that has joined the network: a host or a client. Peers reach each other by key, directly or through a relay. |
| Device | A peer as one of its person's keys: what a code enrols and their log lists. An older device outranks a newer one. |
| Host | A peer that runs agents: a machine running `pikibun connect` (also started by the desktop app's Local hosts) next to Pi. It is one of its person's devices, not a workspace's: it runs their sessions in every workspace they belong to, and other members' only where they offered it to the workspace and an owner or admin accepted. |
| Client | A peer that runs no agent: an app or a browser. It sends messages to hosts and shows what their sessions do. Host and client are roles, not kinds of computer: a desktop app that starts Local hosts is a client, and each host it starts is a peer of its own. |
| Relay | A server that two peers talk through when they can't connect directly. It sees who talks to whom, never what, and decides nothing. |
| Workspace | A team's shared home: members, repositories and sessions. Each member is an owner, an admin, a collaborator, a member or a viewer. |
| Model | A Pi model a host offers. Its credentials never leave the host. |
| Session | One agent conversation on one host, in its own worktree where the agent clones the workspace's repositories. It always runs as its owner. |
| Shared message, side ask | Shared messages drive the session's work; side asks are read-only questions in separate threads. |
| Tool group | The tools a member's sessions may run. A call outside it is refused; nothing waits for anyone's approval. |
| Offer | Something a member puts at a workspace's disposal, kept where it was: a host, a credential, an extension. An owner or admin accepts, disables or disallows it. |

The design, with what was measured and what it doesn't protect against, is in [Pikibun as a mesh](design/mesh.md).
