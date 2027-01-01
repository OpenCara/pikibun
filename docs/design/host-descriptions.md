# What a host is for

Status: implemented. User docs: [Hosts → Describing a host](../hosts.md#describing-a-host).

An agent that starts a session on another host, and a person who picks one, saw a name and its hardware. Neither says
"this one has the staging database" or "leave this one for long builds". A host now has a description of at most 500
characters. Its owner writes it, a workspace's owners and admins accept it or write another, and the workspace's
sessions read the result.

## Where each part is kept

| What | Where | Who signs it |
|---|---|---|
| The owner's words | `device-description.<the device key in hex>` in the owner's own log, beside `device-name.`: `{ "text": …, "round": n }` | Any device of the host's person |
| The workspace's decision | `host-description.<the device key in hex>` in the workspace's log, `{ "text": …, "owners": …, "round": n }` | An owner or admin, as any setting |

The decision holds the text itself, and the owner's words as they read when it was made (`null` where there were none).
`text` equal to `owners` means the owner's words were accepted; anything else is the workspace's own text. `round` counts how often the owner
took the description away, and the decision copies it.

`hostDescription` in `packages/shared/src/host-descriptions.ts` reads the two together:

- **Nothing decided.** The words of a workspace's owner or admin stand at once, as [their hosts' offers](mesh-offers.md#a-shared-host)
  do: they could sign the acceptance the moment after anyway. Anyone else's wait.
- **Accepted.** That text stands. If its owner changes it, the accepted text stays and the new one waits, so nobody
  accepts one thing and gets another. If the owner is an owner or admin, the change stands at once. If the owner takes
  the description away, nothing stands, and what was accepted before doesn't come back when they write one again, the
  same words included: its `round` is an earlier one.
- **Replaced.** The workspace's text stands over anyone's, an owner's own host included. If the host's owner then
  writes something new, it waits beside it.

Accepting names the text that was read. A host or an app whose copy of the owner's log has another text by then refuses
with 409, rather than accept words nobody read.

## Why not an offer

[An offer](mesh-offers.md) is what else a member proposes and an admin answers. The host's own offer couldn't carry the
text: a changed offer is unanswered again, so fixing a typo would stop the host taking members' sessions. An offer of
its own could, but its owner would sign one in every workspace, again at each change. The owner's log is read by every member of their workspaces already, and one entry there serves all of them.

## What sessions read

- `sessions` `list` gives each host in `hosts` its `description`.
- `workspace` `hosts` lists every member's host, one that is off too, with its description.

Both give only the text that stands. A description that waits is never shown to an agent: it is text by someone the
workspace gives no say over its agents, and it would reach every session that lists hosts. For the same reason the
asking host takes descriptions from its own logs, and drops one that another host's answer carries.

Placement doesn't read descriptions. An agent that chooses by one names the host in `placement` `hosts`, or leaves it out
with `avoid` ([how agents are told to](host-placement.md#what-a-host-is-for)).

The `workspace` tool changes no description. Hosts are left out of what it changes
([decision 10](workspace-tool.md#decisions)), and accepting text for every session is a person's to do.

## What it doesn't protect against

- **Who sees the owner's words.** Every member of every workspace its owner is in keeps the owner's log, so they can
  read a description that waits, or that another workspace replaced. It is no place for a secret.
- **An accepted description that misleads.** It is read as text by agents. An owner or admin who accepts it vouches for it.
- **A copy that hasn't heard yet.** A host goes by the logs it has until it syncs, as for any setting.

## Tests

`tests/host-descriptions.test.ts` (the rules, and two hosts by the commands), `tests/mesh-app.test.ts` (the app's door),
`tests/mesh-between.test.ts` and `tests/workspace-tool.test.ts` (what sessions read), and
`apps/nsh/tests/settings.test.tsx` (the screens).
