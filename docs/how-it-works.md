# How it works

Pikibun is peer to peer. There is **no Pikibun server**: every host that runs agents, every app and every browser is a peer on one network, and sessions, their files, model logins and Git tokens stay on the machines of the people they belong to. A team needs its members' machines and a [relay](relays.md) they can all reach, which holds nothing.

```text
 an app or a browser ──iroh──▶ a member's host ◀──iroh──▶ another member's host
 (one of your devices)         (pikibun connect + Pi)     (keeps the same logs)
```

## The network

- **Every peer has a key.** Hosts, apps and browsers are peers of one network, carried by [iroh](https://www.iroh.computer). Each has a device key of its own, proves it on every connection, and is reached by it. No account on a server and no certificate authority says who a peer is: the logs below do.
- **Direct where networks allow, through a relay otherwise.** A host opens an [endpoint](hosts.md#the-hosts-endpoint) with nothing to open in a firewall and no tunnel. Between hosts and installed apps, a connection starts on a relay and moves to a direct path where the two networks allow one, usually within a few seconds; a browser always connects through a relay. An installed app also [finds the hosts](hosts.md#finding-a-host-on-your-network-and-its-token) on its LAN, tailnet or ZeroTier network.
- **A relay carries, and reads nothing.** Everything is encrypted between the two ends, so a relay sees who talks to whom, never what ([what is end to end, and what isn't](design/mesh-e2ee.md)). A workspace's owners and admins choose its [relays](relays.md): Pikibun's public one, `relay.pikibun.com`, until they name others, and any host with a public address can serve one.

## Who decides, and where things are kept

- **You are your devices.** A log that your devices sign says which keys are yours, your name, and where your hosts are reached. A device joins by a code from one that is already yours; a recovery code, made once, outranks them all.
- **A workspace is a log too**, which its members' devices sign: its members and their roles, its repositories and network policy, its tool groups, and what members offer it (a host to run sessions on, a credential, an extension) with what its owners and admins answered. Every member's host keeps a copy.
- **A host decides for itself.** It runs the agents and decides everything about its sessions from its own copy of the logs, at each request and each tool call: which device asks, whose it is, and what that person's role allows. Pi's configuration and model credentials, each session's files and its conversation stay there. Whoever operates a host can read every session on it.
- **Credentials stay with their owner.** Model credentials never leave the host where Pi is signed in. A token for a Git host is kept by its owner's hosts, in no log and no sandbox; lent to a workspace, it is used through the lender's own host ([Hosts](hosts.md#tokens-for-git-hosts)).
- **What that costs.** Each session lives on one host: while that host is off, its sessions can't be read and no work runs on them. A change reaches the hosts that are up at once, and a host that was off when it next syncs. Until then it decides from what it knew: a removed member keeps what they had on a host that hasn't heard ([what that means](design/mesh.md#what-it-doesnt-protect-against)).
- **One app.** Written on Native Shell, it runs on the web, as the desktop and phone apps and in a terminal (see [the apps](apps.md)). It keeps your logs, and asks hosts for sessions.

## The main concepts

| Concept | What it is |
|---|---|
| Person | You: the set of your devices, by a log they sign. |
| Device | A host, an app or a browser with a key of its own. An older device outranks a newer one. |
| Workspace | A team's shared home: members, repositories and sessions. Each member is an owner, an admin, a collaborator, a member or a viewer. |
| Host | A machine running `pikibun connect` (also started by the desktop app's Local hosts) next to Pi. It is one of its person's devices, not a workspace's: it runs their sessions in every workspace they belong to, and other members' only where they offered it to the workspace and an owner or admin accepted. |
| Model | A Pi model a host offers. Its credentials never leave the host. |
| Session | One agent conversation on one host, in its own worktree where the agent clones the workspace's repositories. It always runs as its owner. |
| Shared message, side ask | Shared messages drive the session's work; side asks are read-only questions in separate threads. |
| Tool group | The tools a member's sessions may run. A call outside it is refused; nothing waits for anyone's approval. |
| Offer | Something a member puts at a workspace's disposal, kept where it was: a host, a credential, an extension. An owner or admin accepts, disables or disallows it. |

The design, with what was measured and what it doesn't protect against, is in [Pikibun as a mesh](design/mesh.md).
