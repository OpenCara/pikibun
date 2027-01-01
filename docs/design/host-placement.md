# Host hardware and placement of sub-task sessions

> **From before the mesh.** This note describes Pikibun with a Pikibun server. [Pikibun as a mesh](mesh.md) replaces that server, and [what went with it](mesh.md#what-went-with-the-pikibun-server) says what of this is gone. What a host itself does, in its sandbox and with its sessions, is as described here unless a mesh note says otherwise. How a host places a sub-task's session on the mesh is [Placement on the mesh](#placement-on-the-mesh), below.

Two pieces that build on each other:

1. **Hardware reports.** Each connector tells the Pikibun server what machine it runs on: operating system, CPU,
   memory, disk and GPUs, and how busy the machine is. Host pages show it, and the server uses it for placement.
2. **Placement.** The `sessions` tool's `create` can let the server choose the host for a sub-task, from conditions
   the agent states (a GPU, enough memory or CPUs, a platform, which models) and from how loaded each candidate host
   is, rather than naming one model, and so one host, itself.

## Hardware reports

The connector reports `HostHardware` (`packages/shared/src/hardware.ts`) on its own callback,
`POST /api/connectors/self/hardware`, once it is connected (after its manifest) and again every five minutes:

| Field | Source |
|---|---|
| `platform`, `release`, `arch`, `wsl` | `process.platform`, `os.release()`, `process.arch`; WSL from `/proc/sys/kernel/osrelease` |
| `cpuModel`, `cpus` | `os.cpus()[0].model`, `os.availableParallelism()` |
| `memoryBytes`, `freeMemoryBytes` | `os.totalmem()`; what programs can still get ([below](#free-memory-and-load)) |
| `diskBytes`, `freeDiskBytes` | `statfs` of the connector's data directory, where sessions live |
| `load` | `os.loadavg()`; on Windows, where that is always zero, from the processors' times ([below](#free-memory-and-load)) |
| `gpus` | Linux DRM devices in `/sys/class/drm` (vendor id, `mem_info_vram_total`), `nvidia-smi` for NVIDIA names and memory (also WSL's), `system_profiler` on macOS; each probe best-effort with a short timeout, the slow ones once per connector process |

### Free memory and load

Both are read by whoever places work, so they say the same on each system (#842):

- **Free memory is what programs can still get**, not what holds nothing. On Linux `os.freemem()` is the kernel's
  `MemAvailable`, and on Windows its available memory: both count the file cache. On macOS it counts only pages that
  hold nothing, which macOS keeps few of: a Mac with 36 GB at rest said 0.4. There the connector reads `vm_stat` and adds up the free,
  file-backed and purgeable pages, what Activity Monitor leaves out of **Memory Used**. Where `vm_stat` doesn't answer,
  it is `os.freemem()` as before.
- **Load on Windows is how many processors were busy** on average over one, five and fifteen minutes, from
  `os.cpus()`' times, sampled every ten seconds (`CpuLoad`). A connector that just started answers for the time since,
  half a second at least. Unlike a load average it counts no work that waits for a processor, so it never passes the
  number of processors.

It is its own callback, not part of the manifest, because the manifest route refuses fields it doesn't know: a new
connector reporting hardware to an older Pikibun server would otherwise fail to connect at all. A refused report
(an older server answers 404) stops reporting for that connection, and nothing else changes.

The server validates every field strictly (`parseHardware`: bounded strings without control characters, finite
non-negative numbers, at most 16 GPUs from a fixed vendor list) and keeps it in `connectors.hardware_json`, with the
time it arrived in `connectors.hardware_at`. Revoking or removing a host clears both. Nothing in it is a credential;
it is shown to everyone who can see the host (`ConnectorInfo.hardware`), as its platform already is. Its free memory
and load are only trusted for 15 minutes after a report (`hardwareFresh`), so a host that stopped reporting doesn't
look idle forever; the rest describes the machine and stays.

## Placement

`sessions` `list` now also returns `hosts`: each host that offers the actor a model in this workspace, with its
online state, whether the agent may start sessions there (`agentMayStart`, the same trust rule as before: the actor's
own hosts, and this session's host when the actor owns this session), sandbox, whether a sandboxed session there can
use a GPU, its hardware and its active sessions. Each model names its `host`. A host whose `sandbox` is `unsandboxed`
runs every session without one; a sandboxed session's agent reaches it only as
[Sandboxed work stays sandboxed](#sandboxed-work-stays-sandboxed) says, whatever `agentMayStart` is.

`create` takes `placement` (the tool's `placement` parameter):

| Condition | Meaning |
|---|---|
| `hosts` | Choose only among these host ids |
| `models` | Model patterns, any of which the model must match: a model id `list` returns, `provider/modelId`, or a glob over `provider/modelId` such as `anthropic/*`, as Pi's `enabledModels` take them. A filter, not a preference: every match qualifies and load decides among them; their order only breaks ties between equally loaded hosts. To insist on one model, name it alone |
| `gpu` | A GPU sandboxed sessions there can use: the host reports one and lends it to sandboxed commands (its GPU setting), or the host is unsandboxed |
| `gpu_vendor`, `gpu_memory_gb` | One of its GPUs is of that vendor, or has that much memory |
| `min_cpus`, `min_memory_gb`, `min_free_memory_gb`, `min_free_disk_gb` | At least that many CPUs, memory, free memory (from a fresh report), free disk |
| `platform`, `arch` | `linux`, `darwin`, `win32`; `x64`, `arm64` |

With `placement`, `model` narrows the choice to that model's provider and model id, on whichever host offers it, so
"the same model, wherever there is room" is `model` plus `placement: {}`. Without `model` or `placement.models`, the
candidates are hosts offering this session's current model. `thinking` keeps only hosts offering the model at that
level.

The server (`apps/server/src/placement.ts`) collects every (model, host) pair the actor may use, keeps those whose host
is online, which the agent may start sessions on, which has a sandbox when the calling session runs in one, and which
meet every condition, and picks the one with the lowest load score:

```
score = active sessions on the host (working or waiting, every workspace, and those started in the last
        two minutes that haven't reported yet, so sub-tasks started in a row spread out)
      + 1-minute load average / CPUs          (0.5 when unknown or stale)
      + used memory / total memory            (0.5 when unknown or stale)
```

Ties go to this session's own host, then to the earlier `models` pattern, then to the host's id, so the same state always gives the same answer. Load deciding before the patterns' order is deliberate: placement is load balancing among what qualifies, and an agent that prefers one model names that one (and relaxes to more if it is refused). An empty placement for a model with no host (test fixtures' workspace models) is ignored rather than refused, so `placement: {}` never turns a create that would work into one that fails. A host
with no hardware report can still be chosen when no hardware condition is set. When nothing qualifies, the call is
refused (`placement_unsatisfied`) with how many hosts each condition ruled out, so the agent can relax them or tell
the person. The result names the chosen host and why (`placement`: candidates, the chosen score, and the conditions).

The workspace's **Sub-task sessions** setting still applies: with `childModels` off, `placement.models` and `model`
are refused, and placement only moves the parent's current model between hosts.

### What placement doesn't change

- **Trust.** Placement never starts a session on a host the agent couldn't start one on by naming its model: another
  member's host still needs a person to start the session there. Such hosts show `agentMayStart: false` in `list`, and
  a refusal says when only they would qualify.
- **Sandboxing.** A session the agent starts runs in its host's sandbox, as before; `gpu` asks for a GPU that
  sandbox can reach. The one exception is `host_environment: true`, below. Where the host has no sandbox at all, the
  next section decides.
- **Limits.** The per-session children limit, fan-out, hops and audience checks apply as for any `create`.

### Sandboxed work stays sandboxed

A host can run every session without a sandbox (`--unsafe-no-sandbox`, capability `unsandboxed`). Placement used to
treat it like any other host the agent may start sessions on, and so did a `create` that names a model there: an agent
working in a sandbox, possibly steered by something hostile it read, could continue the work outside one, on the
actor's own machine, with nobody deciding that (finding 61 of #479). Load balancing made it likely rather than
contrived: an idle unsandboxed host scores lowest.

So where the calling session runs in a sandbox (`sessionSandboxed` in `placement.ts`: it wasn't started directly on
its host, and its host's connector doesn't run unsandboxed), the Pikibun server keeps what its agent starts in one:

- `placeChild` leaves unsandboxed hosts out (`sandboxedOnly`), and a `placement_unsatisfied` refusal counts them
  ("running sessions without a sandbox") and names the explicit path below;
- a `create` whose model, named or inherited, sits on an unsandboxed host is refused (`sandbox_required`) whether or
  not it has a `placement`, so the rule doesn't depend on which parameters the agent used. It comes after the trust
  check, so another member's host is refused as that (`connector_trust_required`), not with a path that can't work;
- the `schedule` tool neither makes nor changes (but for pausing, and deleting) a schedule whose runs start, or can
  fall back, on an unsandboxed host, whoever chose that host ([workspace schedules](workspace-schedules.md));
- a `send` or `ask` to an existing session that runs without a sandbox (directly on its host, or on an unsandboxed
  host) is refused (`sandbox_required`) in a message that came from another session (`xs:`) or a scheduled run
  (`schedule:`), below.

The explicit path is the one a session directly on a host already has: `host_environment: true` with exactly one host
in `placement.hosts`, in a message a person sent. On an unsandboxed host there is no sandbox to leave, so the new
session is an ordinary one there (`createSession` gets no `hostEnvironment`, which it refuses for such a host), and the
`session.cross_session.created` audit records `unsandboxedHost` beside `hostEnvironment`.

There is no workspace setting that lifts the rule. A setting would be read by every message, including those from
other sessions and schedules, which is exactly where nobody is looking; the explicit path asks for the decision where
a person made a request. A session that already runs without a sandbox (directly on its host, or on an unsandboxed
host) is not restricted: its agent already has a machine, so the rule would protect nothing.

What this changes for existing workspaces: a sandboxed session's sub-agents no longer spread onto the sender's
unsandboxed hosts by load, and an agent that named a model there is refused with the path above. Workspaces whose
hosts are all unsandboxed, or all sandboxed, see no change.

Auto mode (`POST /api/workspaces/:id/auto-mode`) is not on this path: it answers a person's client, which then starts
the session or sends the message itself, and it already scores unsandboxed hosts down.

#### Messages to sessions outside a sandbox

Starting a session is not the only way to have an agent outside a sandbox work: a `send` drives an existing one, and
an `ask` runs its agent too, with the machine readable to it, and brings its answer back. So the check in
`requireSandboxedTarget` (`cross-session.ts`) refuses both, `access: read` included, where the calling session runs in a
sandbox, the other session doesn't (`sessionSandboxed` of each), and the message the agent is working on didn't come
from a person: its request is a message from another session or a scheduled run. The refusal says that only a
message a person sent in this session reaches it, and to tell the person, or to work with a sandboxed session. Nothing
is delivered or recorded.

In a message a person sent, `send` and `ask` reach such a session with no further flag. Unlike `create`, there is no
host to choose: the agent names the one session, as the person can see in its call, and no load balancing picks it,
so the person's message is the decision `host_environment: true` stands for in `create`. A flag would add nothing a
hostile page couldn't also ask for in that same message. That keeps the rule where it matters: what reaches a
sandboxed session from elsewhere, including through a chain of sessions (a sandboxed session relaying to another
sandboxed one, whose agent then works on an `xs:` message), can't continue outside a sandbox unattended.

The other actions are left as they are, deliberately. `read` and `list` show what a person could read, and run no
agent. `stop` only halts work, and `archive` only ends a session; neither has the other agent do anything. A
notification brings a finished message's outcome back to the session that sent it: a session outside a sandbox gets
one only for a message it sent itself, and takes in that reply as it would with a `read` or `wait`. A session that already runs without a sandbox sends and asks as
before.

#### On the mesh

With no Pikibun server, a session's host answers its `sessions` tool (`apps/runner/src/mesh/between.ts`), and it keeps
the same rule there (finding 107 of #654, which the mesh had lost):

- **Where each session runs.** A session runs in a sandbox unless it was started directly on its host
  (`hostEnvironment`) or its host runs every session without one (`runsSandboxed`, which the runtime answers for each
  session from its binding). A session whose binding can't be read counts as outside a sandbox when it is the one
  messaged, and as inside one when it is the one sending, so not knowing never lets a message through.
- **Who sent the message the agent works on.** Every message a host submits itself, a message from another session
  (`xs:`), a notification, a run of a session's schedule (`schedule:`) or of a workspace's (`ws:`), is recorded as
  unattended (its admission, a line appended to `mesh/unattended-runs.log`, kept for a week) before it is submitted
  (`recordingUnattended`), and its run is marked so in the session's state for as long as it lasts, past that week
  too (#941). A message is a person's only when its run isn't marked and its admission isn't there, and the record fails
  closed: for a week after it was found unreadable (it is moved aside and reported), and after more than 100,000
  runs in a week pushed out a recent one until that run would have been dropped anyway, every admission it doesn't
  list counts as unattended. A last line a stopped host left unfinished is dropped, as that run was never
  submitted. Recording first means a host
  that stops between submitting and recording can't make a relay look like a person's message (finding 84).
- **`send` and `ask`** from a sandboxed session to one outside a sandbox are refused unless a person sent the message,
  as above, or the asking session started that one itself
  ([A session's own children](mesh-between-sessions.md#a-sessions-own-children-outside-the-sandbox)).
- **Across hosts.** The asking host says, in its `between` request, whether the asking session runs in a sandbox
  (`sandboxed`) and whether a person sent the message (`person`), and the host asked applies the rule to its own
  session. A request that says neither, as one from an older host, is taken as a sandboxed session's relay: an older
  host's agent reaches a session outside a sandbox on an updated host only once the older host is updated too. The
  host asked has only the asking host's word for both, as for everything else that host says of its sessions; it is
  the person's own device or one they trust with their account, and a sandboxed agent can't change what its host
  sends.
- **`create` with a message** where the new session would run outside a sandbox (on a host that runs sessions without
  one) is taken in any message, a relay's or a scheduled run's too (#812): starting a session there is what the agent
  was asked for, and a later `send` to it meets the rule above. On a host that starts a person's sessions in their personal workspace directly on the host by default, a
  session that a sandboxed session starts is started in the sandbox instead.
- **`create` with `host_environment: true`** works as below: the asking host refuses it unless `placement.hosts`
  names one host, and carries `hostEnvironment` to that host if it is another; the host that starts it applies the rule of a person's own `session-create` (its own
  person, or a member granted sessions on it; on a host without a sandbox, an ordinary session there). Left out,
  the sub-session of a session directly on its host stays on the host where the host's own person sent the message,
  and `host_environment: false` keeps it in the sandbox. The result says `hostEnvironment: true` when the new session
  runs without a sandbox. Where the host's own person turned off `agentHostSessions`, that host refuses both with 403
  ([The host's switch](mesh-between-sessions.md#the-hosts-switch)).
- **Recorded, not approved.** No approval shows the target, as the Pikibun server's did. The host that starts the
  session records it instead: `session.created` in the new session's activity says `hostEnvironment: asked` or
  `inherited` where it runs directly on a host that has a sandbox, and `unsandboxed` on a host without one, where
  every session an agent starts runs on the host, with the asking session's title; the `create` in the host's ledger
  of what it allowed says the same, with the asking session's ID, and the host's page in the app lists it
  ([What the host records](mesh-between-sessions.md#what-the-host-records)).

### Sessions directly on a host

`create` with `host_environment: true` starts the session directly on its host, without the sandbox, as a person can
from the app. The server passes `hostEnvironment` to the same `createSession` a person's request reaches, so the same
checks apply: only the host's owner, or a member they granted sessions on it, the host accepting such sessions
(`host_sessions_off`), and a connector that supports them (`connector_update_required`, `host_unsandboxed`). On top of
those, the agent's call:

- needed a message a person sent with the Pikibun server: a run admitted for a cross-session message (`xs:`) or a
  schedule (`schedule:`) was refused (`host_session_person_required`). On the mesh it no longer does (#812): an agent
  that another session or a schedule asked to start a session on the host does so, for the person the message is
  from, where that person may start one there themselves. The checks of the host that starts it are what keep it to
  the people its owner chose;
- names exactly one host in `placement.hosts`, so the session never lands on a machine nobody chose (`invalid_input`);
- shows "directly on the host, without the sandbox" in its approval target, and is audited with `hostEnvironment`
  (on the mesh there is no approval, and `session.created` says `hostEnvironment: asked`).

`piki:sub-agents` adds no workspace conditions or balancing to such a call.

**Left out, beside a parent on its host.** A `create` that says nothing of `host_environment` runs on the host too
where all of these hold (`subSessionInheritsHost`, `cross-session.ts`): the session that starts it itself runs on its
host, the new one lands on that same host, a person sent the message, and that person is the host's owner. The person
already chose that machine, without the sandbox, for this work, and the sub-task's commands could as well be the
parent's own; a sub-task that silently lost the host's files and tools was the surprise. Every other case stays in the
sandbox as before: another host, a member's message (a granted member names `host_environment` themselves), a chain of
agents or a schedule, and `host_environment: false`. If the host refuses a session on it now (its owner turned them
off, an older connector), the sub-session starts in the sandbox rather than failing. The audit entry says
`inheritedHostEnvironment` (on the mesh, `session.created` says `hostEnvironment: inherited`).

Whether a person sent the message is read from the run admission's `request_id`: the server's own submissions name
their source in it, `xs:<message>` for a cross-session message or notification (`cross-session.ts`) and
`schedule:<id>:<at>` for a scheduled run (`scheduled-prompts.ts`); every other admission comes from a person's request
to the sessions API. A new path that submits messages on its own must name itself with such a prefix and add it to
`personSent` in `cross-session.ts`. A person choosing a `requestId` with one of these prefixes only refuses themselves.

## Placement on the mesh

With no Pikibun server, the asking session's host answers the `sessions` tool (`apps/runner/src/mesh/between.ts`), and it
places a session by what the hosts say of themselves. Until #821 it read only `placement.hosts` and exact
`placement.models`, dropped every other condition without a word, and `list` said `gpu: false` and `load: 0` for every
host, while the tool's description and the sub-agents extension promised the least loaded qualifying host. The owner
chose to make placement real where the hosts can tell (#821):

- **What a host says of itself.** Each host's own entry in `list` (`#hostEntry`) carries `activeSessions`: its
  sessions working or waiting now, in every workspace, from each session's recorded activity, the honest load figure
  a host has. Where its connector measures its hardware (`HardwareProbe`, as for the host's description), the entry
  also carries `hardware`, in gigabytes (`describedHardware`: platform, arch, CPUs, memory and free memory, free disk
  where `statfs` answers, the 1-minute load, and its GPUs with vendor, name and
  memory where found), and `gpu`: whether its sessions can use a GPU (on a host without a sandbox, whether it has one;
  on a sandboxed host, whether it lends one to sandboxed commands, its GPU setting, and the sandbox reaches it). The
  connector's facet answers both (`HostFacet.hardware`). A host that doesn't know its hardware leaves both out, and no
  host says `load` any more. In the merged list, an older host's `gpu: false` and `load: 0` are dropped where it
  reports no hardware, since they said nothing. The asking host takes from each host only what it says of itself
  (`qualified`): of its `hosts`, the one entry with the answering host's own ID, and its `models` as that host's. Until
  #949 an answer could describe another host, and so send a sandboxed session's sub-agent to one without a sandbox.
- **What a host is for.** An entry's `description` is the one that stands in the workspace, which the asking host reads
  from its own logs and never from the other host's answer ([host descriptions](host-descriptions.md)).
- **When the asking host chooses.** A `create` whose `placement` names no `hosts`: with conditions (`models`, or any of
  `gpu`, `gpu_vendor`, `gpu_memory_gb`, `min_cpus`, `min_memory_gb`, `min_free_memory_gb`, `min_free_disk_gb`,
  `platform`, `arch`), with hosts to `avoid`, or empty, as the extension's `balance` adds it
  ([an empty placement](#an-empty-placement)). Without `placement`, the session starts on the asking host.
- **How it chooses.** The asking host lists the hosts as `list` does, itself and every host it reaches for the person
  (`#everywhere`), and keeps those that may start the person's sessions (`agentMayStart`), that run sessions in a
  sandbox where the asking session runs in one, that offer the model (`model`, any of `placement.models`, or else the
  asking session's current model, which the asking host isn't held to, as it falls back to the session's own), and
  that meet every condition by what they report (`placementShortfalls`), less those in `avoid`. Of those it takes one
  [by room](#by-room). It then starts the session there exactly
  as if `placement.hosts` named it: itself, or through `between` to the host chosen, with the conditions carried on
  and `models` narrowed to the one model it matched there, so an older host, which compares names exactly, starts
  the same model. The result adds `placement`: the host chosen and why (`reason`), the conditions, its active
  sessions, and how many hosts qualified of how many answered. `avoid` is never sent on: an older host would refuse it. Choosing lists every host the asking host reaches (16 at most, 15 seconds
  each, as `list`), so a create with conditions takes as long as a `list`.
- **`models` take globs.** Model IDs, `provider/model`, or globs over `provider/model` such as `anthropic/*`
  (`modelPatternMatches`), on the choosing host and on a host named in `hosts`; the first pattern that matches one of
  the host's models runs the session. A host named that offers no match refuses now, rather than starting the asking
  session's own model.
- **What a host doesn't report, it doesn't meet.** A condition on something a host doesn't report (its hardware at
  all, its free disk, a GPU's memory) rules that host out. Where no host reports it, the refusal says so: `No host
  reports its free disk, so none can be chosen for min_free_disk_gb 10: name a host in placement hosts, ...`. Of the
  two ways the owner left open, refusing and returning the condition as `ignored`, this is the refusal: the agent
  learns before anything starts that the condition can't be checked, and naming a host is how it goes on without the
  check.
- **A named host checks itself.** With `hosts` there is nothing to choose, but the host named checks the conditions
  against what it reports (`#create`) and refuses one it reports and doesn't meet; one it doesn't report isn't held
  against it, as the agent chose that host. The same check runs again on a host that was chosen, so one whose free
  memory dropped between the list and the create refuses rather than starts.
- **Refusals.** Where no host qualifies: `No host qualifies for placement (<conditions>): <host>: <what it lacks>;
  ...`, each host's reasons in a few words (`8 CPUs (min_cpus 16)`, `reports no hardware (gpu true)`, `takes no
  session of yours in this workspace`), with how many hosts didn't answer. These texts, and the refusal of `models`
  where the workspace keeps sub-agents on their parent's model, are `placementRefusals` in
  `packages/shared/src/cross-session.ts`: `between.ts` builds its refusals from them, and the tests of `between.ts`
  and of the sub-agents extension read them, so rewording one fails a test where the extension stops recognising it.
- **Sandboxed work stays sandboxed.** #812 lets an agent start a session on a host without a sandbox by naming it.
  Conditions never choose such a host for a sandboxed session, for the reason finding 61 of #479 gave: an idle host
  without a sandbox would often have the most room. The refusal names such a host and the way to it,
  `placement.hosts`.
- **Older hosts.** An older connector reports no hardware in `list`, so its host qualifies only where no hardware
  condition is set (and, when chosen by room, only after hosts that report some; its `activeSessions` counted the person's sessions there
  that aren't archived); chosen, it starts the session as it starts one named in `hosts`. An older asking host drops
  the conditions, as before. Agents get the new behaviour where the asking host has this connector.

A host measures its hardware when it answers `list`, so nothing is older than the request, but for the half minute an
empty placement reuses; there is no report every five minutes, as there was for the Pikibun server.

### By room

Until #842 the host with the fewest active sessions was chosen, so a 4-CPU server with none beat a 12-CPU desktop with
one. The owner chose hardware and live load instead (2027-01-01). `packages/shared/src/host-room.ts` has the rule:

- **Room** is a host's free CPUs (its CPUs less its one-minute load) and free memory, each divided by its sessions at
  work and the new one. A session is taken to want 2 CPUs and 4 GB, and the scarcer of the two counts. A session at work
  often waits for its model and shows in no load, which is why sessions divide what the load leaves.
- **The asking host keeps it** while that leaves the session room for two (4 free CPUs and 8 GB), or unless another host
  has at least half as much room again: another host has to clone the repositories first.
- **A host short of memory or disk** (under 1 GB or 5 GB free) comes last, the asking host too. Where all are, it stays.
- **What a host doesn't say**: without a load, half its CPUs are taken as busy; a host without hardware comes
  after every one that reports some and isn't short, and is compared with others like it as a small host, 4 CPUs and
  8 GB. At first it was only taken as a small host. In the first run between real hosts (2027-01-01) that put a
  sub-agent on the smallest server, whose old connector reported nothing, while hosts with more free were known.
- **One placed counts at once.** A host says that a session works only once it does, and its load follows a minute later.
  So the asking host counts each session it placed in the last minute where the host doesn't show it at work yet, one
  still being started included, and chooses for one at a time, so ten started together spread.
- **Windows and WSL on one computer** are two hosts that share its CPUs. Two hosts of one person, one on WSL and one on
  Windows, with the same processor and number of CPUs, have their sessions and loads added up. It is a guess: two like
  computers are then each taken as busier than they are. The check that
  saves asking others looks at the asking host alone, so it misses the other half.

Room is what hosts say of themselves, as activity was. A host that lies about it draws work to itself, as the
hardware, sandbox and models in its answer count for itself only, from a person who may start sessions there already
and only on the very model the session has.

### An empty placement

- **It asks no other host while this one has room**, so most sub-agents start as fast as before. Otherwise it waits five
  seconds for the others, not fifteen, and reuses what they said for half a minute, with what it placed since counted.
- **Where the host chosen refuses** (403, 404 or 409), it starts on the asking host, and the reason says so. One chosen
  for conditions is refused as before.
- **With only `avoid`**, it is treated the same, unless `avoid` has the asking host itself. The extension adds the
  workspace's `avoid` to the agent's, so an agent never undoes it by leaving out a host of its own.
- **After a create on another host fails**, the next one asks the hosts again instead of reusing what they said.
- **Where no host qualifies**, as when none offers the model named, the asking host answers as it does without
  `placement`.
- **A session held to an agent's tools** stays on its host, as for conditions.
- **From a session directly on the host**, a sub-agent that goes elsewhere runs in that host's sandbox, without this
  host's files. Agents are told to name this host for work that needs them.

### The same model under another name

A session's model is a provider and a model's ID, and one person's hosts often reach the same model under different
providers' names (`anthropic/claude-opus-5-6`, `claude/claude-opus-5-6`). Needing both to match left most of one's own
hosts out. So where a `create` names no model, a host of the same person (by their own log, `ownHosts`, not by what a
host says) qualifies with the same ID under any provider. The `create` then names that model, with the session's
reasoning level where it is offered there, and the reason says so. It may be billed to another account: the owner chose
that. Another member's host still needs the exact model, and so does every host where the workspace keeps sub-agents on
their parent's model, as the host asked would refuse a model named.

### What a host is for

Nothing here reads descriptions: they are words, and the agent knows the task. The `sessions` tool and the sub-agents
skill tell it to read them in `list` before it starts a sub-agent, to name a host that fits in `hosts`, and to put one
that says to keep off in `avoid`. A workspace can set `avoid` for every sub-agent in the extension's `placement`.

An agent of the workspace (`create` with `agent`) is still placed by its own list of choices, and among hosts that one
choice fits by the fewest active sessions, as the app places it ([rooms and agents](rooms-and-agents.md)).

## The sub-agents extension: piki:sub-agents

Placement is a parameter the agent may or may not use. `piki:sub-agents` (`extensions/sub-agents/`, a hook package like
`piki:pr-flow`, workflow, built into the connector and published as `@pikibun/pi-sub-agents`) makes it the workspace's
policy, without a tool of its own:

- `before_agent_start` adds when to delegate (`delegate`), how to state conditions per task, the workspace's defaults,
  the per-message limit where the workspace sets one, and how to collect results.
- `tool_call` on `sessions` `create` fills the workspace's `placement` conditions in where the call leaves them out
  (the agent's own win), adds its `models` patterns where the call names no model, adds an empty placement with
  `balance` on ([which has the host choose by room](#an-empty-placement)), sets `notify` for a
  call with a message, and, where the workspace sets `max-sub-agents` (by default there is no limit), blocks a create past it for the message (counting successful creates and
  those still under way, so creates the runtime started together can't pass it; reset by each message's
  `before_agent_start`). Pikibun's adapter applies changes to `event.input`
  ([host extensions](host-extensions.md)), and the tool's own checks run on the changed call.
- `tool_result` notes where the sub-agent runs (the host chosen, from the result's `placement`) and how to collect it,
  or, on a refusal that no host qualifies or reports a condition, what to do; where a host was left out for running
  without a sandbox, it says that this is Pikibun's rule and not a condition to relax.

It needs `piki:sessions`, a session-tool switch, rather than being merged into it: merging would give that switch
hooks and settings, which session-tool extensions don't have, change every workspace that already uses the tool
(delegation guidance and caps on every message), and lose the managed npm updates session-tool extensions can't take.
The catalogue says so instead (`needs: ["piki:sessions"]`): a workspace's first add of Sub-agents, turned on, adds
Other sessions where it has no entry (`addNeededExtensions`, audited as `workspace.extension.updated` with `reason:
needed` and `by`), an entry turned off stays off, and the extensions page shows a warning with an **Add** button while
a needed extension is off (`missingNeeds`).

It only shapes calls the agent makes with the sender's own `sessions` tool, so it adds no authority: trust, sandboxing
and the tool's limits apply as above. A refusal that the workspace keeps sub-agents on their parent's model stops it
adding models for the session; it says so in its note, and the agent calls again. Its state is in memory per session,
as `pr-flow`'s.

It reads the host's refusals by their words, since a published extension can't import `packages/shared`. Until #821
it also matched refusals no host said any more (a Pikibun server's `No host offers`, `takes no placement`,
`child_models_disabled`, and the sandbox refusal of a `create` that #812 removed), and its tests fed it hand-written
texts, so nothing failed when a host's wording changed. Those branches are gone; what is left matches the texts of
`placementRefusals`, and its tests feed it those, and the refusals `between.ts` actually throws.

## Compatibility

- The `placement` parameter is the connector's: hosts need a connector from this release for their agents to pass it.
  An older connector's agent keeps naming models.
- A Pikibun server from before this release refuses the `placement` field (`invalid_input`), and answers the hardware
  callback with 404, which the connector takes as "not reported".
- Hosts whose connector reports no hardware show none, and can only be placed on when no hardware condition is set.
