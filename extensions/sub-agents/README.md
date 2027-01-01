# Sub-agents, a Pi extension

Has the agent hand sub-tasks to sub-agents: new Pikibun sessions it starts with the `sessions` tool. The session's own
host answers that tool: it starts each one on itself, or asks another of the workspace's hosts to start it where the
call's `placement` names that one host under `hosts`. With any other placement the session's host picks by room, the
free CPUs and memory for each session at work: itself while it has enough, or else a host with clearly more. Conditions
(a GPU, CPUs, memory, disk, platform, models) narrow that to the hosts that meet them all by what each reports of its
hardware, and a refusal says what each host lacks where none does
([placement on the mesh](../../docs/design/host-placement.md#placement-on-the-mesh)).

1. **When to delegate.** It tells the agent to split work into sub-agents where the parts are independent and can run at
   once, or where a part needs hardware or a model the session's host lacks (`delegate: when-useful`), or only when the
   person asks (`when-asked`).
2. **Where each runs.** Every `sessions create` gets the workspace's conditions (`placement`) and model preferences
   (`models`) where the agent left them out, and, with `balance` on, an empty placement even with no conditions. The
   agent's own conditions win, except that both lists of `avoid` count. The agent is told to read each host's description first, to name one that fits in `hosts`
   and to put one that says to keep off in `avoid`. The sub-agent runs on the first of `models` that matches a model its
   host offers, or else on the session's own model.
3. **How many.** No limit by default; where `max-sub-agents` is set, at most that many per message, and one more
   `create` is refused with why.
4. **Collecting results.** With `notify` on, each sub-agent's outcome comes back to the session when it finishes, and
   the agent is told to collect every result (`sessions wait`) and bring them together before it answers.

It registers no tool. It adds the policy to each message's system prompt (`before_agent_start`), fills in each
`sessions create` call (`tool_call`), and notes on its result how to collect it (`tool_result`). The `sessions` tool's
own rules still apply: the agent starts sessions as its sender, at most twenty for a session, on this session's host,
or on another of the workspace's hosts where this session's host is one of that sender's own or one they let act for
them (`pikibun mesh serve HOST`; see [Hosts](../../docs/hosts.md#tokens-for-git-hosts)). `host_environment: true`
starts one directly on the host `placement.hosts` names, in a message a person sent or one from another session or a
scheduled run, where that person may start such a session there, and this extension adds no placement to such a call.
A sandboxed session's agent also starts one with a message on a host that runs sessions without a sandbox, in any
message.

The policy is also a skill, `sub-agents`, filled in from the settings and offered through `resources_discover`. Where the
skill is listed (`before_agent_start`'s `systemPromptOptions.skills` names it), the system prompt keeps only when to
hand work over, how many per message (where a limit is set), and to read the skill before `sessions create`. Where it isn't, the prompt gets
the whole policy; with `max-sub-agents` 0 there is no skill.

## Settings

| Setting | Default | What it does |
|---|---|---|
| `placement` | empty | Conditions for every sub-agent's host: `key=value` pairs separated by commas, such as `min_free_memory_gb=4, platform=linux`. Keys: `gpu`, `gpu_vendor`, `gpu_memory_gb`, `min_cpus`, `min_memory_gb`, `min_free_memory_gb`, `min_free_disk_gb`, `platform`, `arch`, `hosts`, `avoid` and `models` (lists separated by `\|`). A host that doesn't report what a condition asks about doesn't qualify |
| `models` | empty | Model patterns for sub-agents that name no model, separated by commas: model ids, `provider/model`, or globs such as `anthropic/*`. The host chosen is one that offers a match; the first pattern it matches runs the sub-agent. Empty runs them on the session's own model |
| `balance` | on | Adds an empty `placement` to a `create` that has none, so the session's host chooses by room. Off, a sub-agent with no conditions starts on the session's host |
| `max-sub-agents` | empty | How many sub-agents one message may start; empty sets no limit, 0 starts none |
| `notify` | on | Send each sub-agent's outcome back to the session that started it |
| `delegate` | `when-useful` | `when-useful` or `when-asked` |

## In Pikibun

Every connector has it built in as `piki:sub-agents`. A workspace's owners and admins add it under **Settings →
Workspaces →** the workspace **→ Tools → Extensions → Add extension → Workflows → Sub-agents**. Adding it adds **Other sessions**
(`piki:sessions`) too, whose `sessions` tool it drives; the extensions page warns while that is off. Hosts report
their hardware to `list` from the connector release that brought placement back (#821); an older host qualifies only
for a placement with no hardware condition. [The design](../../docs/design/host-placement.md#placement-on-the-mesh)
says how a host chooses.

## In Pi

```bash
pi install npm:@pikibun/pi-sub-agents
```

Pi has no `sessions` tool of its own, so outside Pikibun it only adds its guidance.
