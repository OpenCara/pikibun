# Sub-agents, a Pi extension

Has the agent hand sub-tasks to sub-agents: new Pikibun sessions it starts with the `sessions` tool. The session's own
host answers that tool: it starts each one on itself, or asks another of the workspace's hosts to start it where the
call's `placement` names that one host under `hosts`. No host is chosen by load or hardware: the Pikibun server did
that, and it is gone ([what went with it](../../docs/design/mesh.md#what-went-with-the-pikibun-server)).

1. **When to delegate.** It tells the agent to split work into sub-agents where the parts are independent and can run at
   once, or where a part needs hardware or a model the session's host lacks (`delegate: when-useful`), or only when the
   person asks (`when-asked`).
2. **Where each runs.** Every `sessions create` gets the workspace's conditions (`placement`) and model preferences
   (`models`) where the agent left them out, and, with `balance` on, a placement even with no conditions. The agent's
   own conditions win. Of a placement, the session's host reads `hosts` and `models` and nothing else: the sub-agent
   runs on the session's host unless `hosts` names one other host, and on the first of `models` that names a model
   its host offers, or else on the session's own model.
3. **How many.** No limit by default; where `max-sub-agents` is set, at most that many per message, and one more
   `create` is refused with why.
4. **Collecting results.** With `notify` on, each sub-agent's outcome comes back to the session when it finishes, and
   the agent is told to collect every result (`sessions wait`) and bring them together before it answers.

It registers no tool. It adds the policy to each message's system prompt (`before_agent_start`), fills in each
`sessions create` call (`tool_call`), and notes on its result how to collect it (`tool_result`). The `sessions` tool's
own rules still apply: the agent starts sessions as its sender, at most twenty for a session, on this session's host,
or on another of the workspace's hosts where this session's host is one of that sender's own or one they let act for
them (`pikibun mesh serve HOST`; see [Hosts](../../docs/hosts.md#tokens-for-git-hosts)). `host_environment: true`
starts one directly on the host `placement.hosts` names, only in a message a person sent and where that person may
start such a session there, and this extension adds no placement to such a call. A sandboxed session's agent starts none with a message on a
host that runs sessions without a sandbox, unless a person sent the message it works on, and the note on such a
refusal says so.

The policy is also a skill, `sub-agents`, filled in from the settings and offered through `resources_discover`. Where the
skill is listed (`before_agent_start`'s `systemPromptOptions.skills` names it), the system prompt keeps only when to
hand work over, how many per message (where a limit is set), and to read the skill before `sessions create`. Where it isn't, the prompt gets
the whole policy; with `max-sub-agents` 0 there is no skill.

## Settings

| Setting | Default | What it does |
|---|---|---|
| `placement` | empty | Conditions for every sub-agent's host: `key=value` pairs separated by commas, such as `min_free_memory_gb=4, platform=linux`. Keys: `gpu`, `gpu_vendor`, `gpu_memory_gb`, `min_cpus`, `min_memory_gb`, `min_free_memory_gb`, `min_free_disk_gb`, `platform`, `arch`, `hosts` and `models` (lists separated by `\|`). The session's host reads `hosts` and `models` only |
| `models` | empty | Model patterns for sub-agents that name no model, separated by commas: model ids, `provider/model`, or globs such as `anthropic/*`. The sub-agent's host takes the first that names one of its models by its id or `provider/model`; a glob names none. Empty runs them on the session's own model |
| `balance` | on | Adds an empty `placement` to a `create` that has none. With a Pikibun server it placed every sub-agent on the least loaded qualifying host; now it changes nothing |
| `max-sub-agents` | empty | How many sub-agents one message may start; empty sets no limit, 0 starts none |
| `notify` | on | Send each sub-agent's outcome back to the session that started it |
| `delegate` | `when-useful` | `when-useful` or `when-asked` |

## In Pikibun

Every connector has it built in as `piki:sub-agents`. A workspace's owners and admins add it under **Settings →
Workspaces →** the workspace **→ Tools → Extensions → Add extension → Workflows → Sub-agents**. Adding it adds **Other sessions**
(`piki:sessions`) too, whose `sessions` tool it drives; the extensions page warns while that is off. Placement by
load and hardware needed a Pikibun server, and went with it: [the design](../../docs/design/host-placement.md) describes
it as it was, and [Sessions that work together](../../docs/design/mesh-between-sessions.md) says what a host does now.

## In Pi

```bash
pi install npm:@pikibun/pi-sub-agents
```

Pi has no `sessions` tool of its own, so outside Pikibun it only adds its guidance.
