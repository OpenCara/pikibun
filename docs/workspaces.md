# Workspaces and members

On a computer, a bar at the top of the app leads to **Work**, to your first workspaces by name, and, from the arrow beside them, to the others. On a phone, a bar at the foot leads to **Work** and **Workspaces**. A yellow dot beside a workspace says that someone mentioned you in its room and waits for an answer.

**All workspaces and sessions** (**Workspaces** on a phone) lists every workspace with its sessions. Your [personal sessions](#your-private-workspace), which are in no workspace, come first, as **Personal**. Put the others in the order you like: drag one by its row (on a phone or tablet, by the grip at its right), or choose **Move up** or **Move down** in its menu. The bar at the top names them in the same order, so the first ones are a press away. The order is yours alone: each of your devices keeps it and your own hosts pass it between them, in no log. A workspace you join or create later goes last.

To clear a workspace you no longer use out of the way, choose **Hide** in its menu: it leaves the list, the bar and **Work** (for you alone, kept as your order is), keeping its place in your order. A **Hidden workspaces** row at the foot of the list shows the hidden ones again, where **Show again** brings one back. Hiding changes nothing else: a new session can still be started in it, a search still finds its sessions, and **Work** shows it when you choose it there. **Personal** can't be hidden.

Create a workspace with **New workspace** in the list or in the bar's menu, or with `pikibun mesh create NAME` on a host; you become its first owner. **Join by a code** is in the list too.

## A workspace's page

Pressing a workspace's name opens its page, on the tab you left it at. Beside its tabs are **Sessions**, which shows its sessions in Work, and **New session**.

- **Room**: the workspace's [room](#the-room), or how to start one.
- **Agents**, in three parts. **Agents**: the workspace's own [agents](#agents), **Your Auto models** (the models you let [Auto](extensions.md#auto-mode-pikiauto-mode) choose for your own messages) and, under **Advanced settings**, **Sub-task sessions**. **Schedules**: what [starts by itself](#schedules). **Memory**: the instructions and memory every session starts with, the notes agents propose for it (see [Workspace memory](extensions.md#workspace-memory-pikimemory)), and **Database**, which host keeps the memory and the schedules.
- **Tools**, in four parts. **Repositories and documents**: what sessions work on and, under **Advanced settings**, **Connections**, the accounts members lend the workspace, and **Push access**, still listed though push identities went with the Pikibun server: a session pushes with its owner's own token, or with an account a member lent the workspace (see [Tokens for Git hosts](hosts.md#tokens-for-git-hosts) and [Sharing a host](hosts.md#sharing-a-host)). **MCP servers**: the ones its members [lend it](extensions.md#remote-mcp-servers). **Extensions**. **Who can use what**: tool groups and members' tools, and **Your GitHub reach**, each member's own choice of whether their own messages may act on [any GitHub repository they can access](github.md#repositories-outside-the-workspace).
- **People**: its members and their roles, and **Invite**.
- **Network**: its ID, its members' devices and which hosts answer, and, for owners and admins, requests to join; **Network access**, where sessions may connect; and **Relays**, which its members' devices use (see [Relays](relays.md)).
- **Settings**: **General**, **Setup** (until a source is added, a host is online and a session started), **Room** (which host keeps it), **Transcripts**, and **Leave**, or **Hand over** for the workspace's first owner. Under **Advanced settings**: **Attachments**, **Prompt cache** (whether hosts [keep sessions' prompt caches warm](models-and-tools.md#prompt-cache-warming)), **Archived sessions** (whether their files are [packed automatically](backups.md#packing-archived-sessions)), **Data export**, **Build caches**, still listed though build caches went with the Pikibun server: no host keeps one, and a session builds from what its sandbox holds, and for owners and admins **Presets**, still listed though [presets are gone](#what-a-new-workspace-starts-with).

**Advanced settings** names what it holds and stays closed until you open it. The search in **Settings** finds every workspace's settings too, those in it included, and opens the page they are on.

On the web the tab is in the page's address (`#/w/<id>/agents/schedules`), so a link to one can be shared and the browser's back and forward buttons move between them. Addresses from before (`#/settings/workspaces/<id>/agents`) still open the page they were about.

In **Tools → Extensions**, each extension shows in a line; opening one shows its whole description, its tools and its switches, and the filter above the list finds one by its name, its source or one of its tools.

## What a new workspace starts with

A workspace starts ready to work in, and its owners and admins narrow it where they want to:

- **Network access** is **Open**: sandboxed commands reach any public host, besides the workspace's repositories. Choose **Allowlist** or **Off** under **Network → Network access** (see [Network access](hosts.md#network-access)).
- **Your GitHub reach** is off for each member until they turn it on: with it on, messages you send yourself, in sessions you own, may act on [any GitHub repository you can access](github.md#repositories-outside-the-workspace). It is each member's own setting, kept in their own log.
- **Extensions**: Pikibun's starter set is on: [context files](extensions.md#context-files-pikicontext-files) (`piki:context-files`), `piki:git`, the GitHub tools (`piki:github`) and the GitHub CLI (`piki:gh`), `piki:node`, `piki:python`, scheduled prompts (`piki:schedule`), other sessions (`piki:sessions`), [workspace management](extensions.md#workspace-management-pikiworkspace) (`piki:workspace`), artifacts (`piki:artifacts`) and skills (`piki:skills`). So is web search and page reading, through the third-party `pi-web-access` package, locked to the digest npm publishes for its pinned version: sandboxed Linux and macOS hosts fetch it themselves on first use and run it in the session's sandbox, and other hosts run it once their owner installs it. The other popular third-party extensions and the prompt audit are listed, turned off, and the rest of [Pikibun's tools](extensions.md#session-tools) are added under **Extensions**.
- **New sessions run on the host** wherever your own host takes them (on someone else's host they start in the sandbox), with **Where it runs → Sandbox** one choice away (see [Starting a session](sessions.md)).

Presets went with the Pikibun server. **New workspace** still asks what the workspace **starts as**, and **Settings → Presets** still lists **Open**, **Balanced** and **Locked down**. A new workspace starts as above whatever is chosen, and applying a preset to a workspace is refused. Set its network access, your GitHub reach and its extensions one at a time instead.

Or start it from one of **your templates**: a workspace's settings and extensions you saved under **You → Sessions → Workspace templates** (or with `pikibun mesh template save WORKSPACE NAME`). **New workspace** lists them under **Starts as**, and `pikibun mesh template use TEMPLATE NAME` does the same on a host. The new workspace is a copy: its network access, repositories, instructions and other settings are the template's, with its extensions on or off as they were. Members, sessions and what members offered of their own (hosts, accounts, keys, skills) aren't carried, and later changes to either leave the other as it is. Your hosts keep your templates and pass them between them; nobody else sees them ([how](design/mesh-templates.md)).

Owners and admins rename a workspace with **General → Rename**, or with `pikibun mesh rename WORKSPACE NAME` on a host; everyone in it sees the new name.

Nobody deletes a workspace: a member leaves it, and its first owner hands it to another member (see [Deleting a workspace](#deleting-a-workspace)).

Owners and admins add people with **Members → Invite**: they choose a role and show a code, which admits one person (see [Invitations and requests to join](#invitations-and-requests-to-join)). **Change role** in a member's menu gives them another role, and **Remove** removes them. Each is an entry in the workspace's log: a host applies it when it hears of it, or when it next syncs if it was off. Below the owners there are four tiers:

- **Viewer**: follows the workspace's sessions read-only and can't start sessions, restore a backup into a new one, or move one to another host. A session role can't give a viewer more than session viewer (read).
- **Member**: starts sessions, and follows other people's sessions read-only unless their owner grants more.
- **Collaborator**: starts sessions, and can send messages and side asks to any session in the workspace.
- **Admin**: everything a collaborator can do, plus managing the workspace and every session in it (see [Managing every session](#managing-every-session)).

Every session is visible to every member of its workspace; there are no private sessions (see [Collaborating on a session](collaboration.md#visibility-and-session-roles)).

| | Owner | Admin | Collaborator | Member | Viewer |
|---|:-:|:-:|:-:|:-:|:-:|
| View every session | ✓ | ✓ | ✓ | ✓ | ✓ |
| Start sessions | ✓ | ✓ | ✓ | ✓ | |
| Send messages to any session and stop its work | ✓ | ✓ | ✓ | | |
| Rename, archive or unarchive any session, change its tool output, give it session roles, turn off its share link | ✓ | ✓ | | | |
| Rename the workspace | ✓ | ✓ | | | |
| Hand the workspace over (its first owner only) | ✓ | | | | |
| Add and remove repositories, set their push policy and Git LFS | ✓ | ✓ | | | |
| Accept, disable or disallow what members offer the workspace (hosts, lent accounts, documents, MCP servers, extensions, skills) | ✓ | ✓ | | | |
| Set network access | ✓ | ✓ | | | |
| Invite, change or remove collaborators, members and viewers | ✓ | ✓ | | | |
| Turn requests to join on or off, admit or refuse who asked | ✓ | ✓ | | | |
| Invite, change or remove admins | ✓ | | | | |
| Choose the host that keeps the workspace's database | ✓ | ✓ | | | |
| Export the workspace | ✓ | ✓ | ✓ | ✓ | ✓ |
| Create, change and delete tool groups; choose the group of collaborators, members and viewers | ✓ | ✓ | | | |
| Make a tool group for owners and admins, and put one of them in it | ✓ | | | | |
| Add, change and remove the workspace's [agents](#agents) | ✓ | ✓ | | | |
| Start a session as one of them | ✓ | ✓ | ✓ | ✓ | |
| Start and close the workspace's [room](#the-room), delete anyone's message in it | ✓ | ✓ | | | |
| Write in the room, and give its agents tasks | ✓ | ✓ | ✓ | ✓ | |
| Read the room | ✓ | ✓ | ✓ | ✓ | ✓ |

## Agents

An **agent** is a name, such as `@reviewer`, for instructions, tools, and the models, reasoning and hosts it runs on. Members choose one when they [start a session](sessions.md#starting-a-session). The session is still theirs: it runs as them, with their own Git account, on a host that takes their sessions.

Owners and admins add them under **Workspaces →** the workspace **→ Agents → New agent**:

- **Name**: 1 to 32 lowercase letters, digits and dashes, starting with a letter. Change it later with **Edit** in the agent's menu: members then mention and choose it by the new name, and the old one is free for another agent. A task in the room that hadn't started under the old name can't be started, so mention the agent again. If another agent takes the old name, starting that task runs it as that one.
- **Description**: a line shown where members choose an agent.
- **Instructions**: what it is told in every message, at most 12 KiB. They come after the session's own rules and before the [workspace memory](extensions.md#workspace-memory-pikimemory). Every member can read them, so never put a secret there.
- **Runs on**: up to eight choices of a model, a host and a reasoning level, in order. The first that can run when the session starts is used, so an agent on a laptop that is asleep runs on its next choice. **Any host that offers it** takes the host with the fewest sessions at work. Naming a host gives nobody access to it: a member's host takes other people's sessions only once it is [shared with the workspace](hosts.md#sharing-a-host).

  When a model fails while the agent works (an outage, a used-up quota, a refused sign-in), Pi first retries it where a retry can help. Then the session goes on with the next choice, and after the last one with those before the one that failed, each tried once for a message. The work carries on where it stopped: the message isn't sent again, and tool calls that finished aren't repeated. The transcript says which model failed and which took over, and the session stays on that one until it fails too or someone chooses another. Only choices on the session's own host count, as a session doesn't change hosts on its own. A choice is passed over where the host doesn't offer its model or has it turned off, where the model lacks the reasoning level, or where the message has images it can't take. If nobody is left to try, the message fails as before. A model someone chose for a message that isn't among the agent's choices has no fallback.
- **Tools**: every tool, or only those you pick. An agent's tools only narrow. A message runs a tool where the agent, the session owner's [tool group](#tool-groups) and the sender's all have it, and an agent without the tools that write to GitHub gives `gh` no write access either.
- **May start**, for an agent held to some tools: the agents its sessions can hand work to though those have tools it lacks. A `@dispatcher` that only reads and starts sessions can so start `@builder`, which writes. It goes by name: if an agent listed here is renamed, list the new name, and an agent that takes the old one is the one that may then be started. **Regular sessions** lets it start sessions of no agent too, on the model, reasoning level and host it picks, with every tool their people have. That suits a dispatcher that chooses a model for each task and hands it over, with no other agent to set up. Such a session can itself start any agent, so tick it only for an agent you would let reach every tool that way.

The tools you pick from are Pikibun's own. The tools of other extensions and of MCP servers stay on for every agent, so one that looks read-only may still have one that writes: switch those under **Extensions**.

A session held to an agent's tools passes them on. A session it starts, itself or by a schedule, is the same agent, with the same instructions and tools, and starts on the same host only. One exception is a regular session, where **May start** has **Regular sessions**: a session it starts in this workspace without naming an agent is then one, on any host, though a schedule's runs are still the same agent. The other is a session it starts as another agent by name (`create {agent}` of its [sessions tool](sessions.md#working-across-sessions)): one listed under **May start**, or one that has no more tools than it and may start no more agents. That one runs with its own instructions and tools, on any host it runs on. The session that started either can send it more work. It may ask any session a question or send one a message that changes nothing, but it has no session with other tools act for it, and it makes and changes no schedule of the workspace or of another session.

A session keeps the agent as it was when it started, also when it is moved, restored or forked. Changing, renaming or removing an agent is for sessions started after. A session's **Details** shows which agent it was started as. Someone who writes in the session may still choose another model for a message.

A workspace has at most 50 agents. They are settings of its log, so a host that was off when one changed says so and starts no session as it until it has caught up. A host or an app from before **May start**, or before **Regular sessions** in it, can't read an agent that has them, and shows or starts none as it until it is updated. In the same way, a session of an agent with several choices of a model can't move to a host from before models had fallbacks until that host is updated. Hosts need a connector that knows agents: the app doesn't start one on an older host, where it would run without its instructions and tools, and names the host as one to update. Agents can't be chosen yet in a schedule ([what comes next](design/rooms-and-agents.md#phases)).

## The room

A workspace's **room** is one conversation of all its members, and the workspace's first page: choosing the workspace opens it. Pikibun itself opens on **Work**, which lists what waits for you in every workspace, a room's mention of you among it.

An owner or admin starts it under **Workspaces →** the workspace **→ Settings → Room**, by choosing the host that keeps it: one of their own, or one [shared with the workspace](hosts.md#sharing-a-host). That host keeps every message, and its owner can read them. It can't be moved to another host yet, and it has no backup, so choose a host that stays on. **Close it** ends the room for everyone, and the same host has its messages again if you start it there again.

- **While its host is off**: nobody can write in the room or give tasks in it. Each device keeps the latest messages, so you can still read those. Sessions on other hosts go on, threads the room started among them: open them from **Work**, and start new ones, as an agent too, with **New session**.
- **Who can read it**: messages are encrypted end to end between each device and the room's host, so no relay or network between them can read them. On the host they are plain text, as sessions are. An owner or admin can turn on **Encrypt messages on the host** in the room's settings, which protects their text if the disk is copied or stolen. It needs the host's [keychain protection](hosts.md#the-hosts-secrets-and-its-disk), which the host's owner turns on. It doesn't keep the messages from the host's owner, and who wrote a message and when stay readable.
- **Writing**: messages are Markdown. HTML and images in one show as text. From a message's menu, reply to it, copy it, or change or delete one of your own. Deleting takes its text away for everyone.
- **Mentioning people**: type `@` and choose a name. They get a [notification](notifications.md), unless they turned **Mentions** off.
- **Giving an agent a task**: mention one of the workspace's [agents](#agents), such as `@reviewer why does this fail?`. That starts a **thread**: a new session of yours, with your Git account, on the first of the agent's choices that can run. What you type shows which host that is. The first time a task of yours goes to someone else's host, the app asks whether you trust it. Mentioning two agents starts two threads. To write about an agent without giving it a task, leave out the `@`.
- **What the agent is told**: your message, and the one it replies to. Where that refers to something else in the room, it can read more with its `room` tool: the latest messages, those around one, or a search. It can't write in the room. An agent held to some tools has it only if you pick **Read the workspace's room**, and so does a member in a [tool group](#tool-groups) made before the room.
- **Threads**: each shows as a card under its message, with how it goes and, once it has finished, the start of its last reply. Opening the card opens the session. Continue there: a reply in the room doesn't reach the agent. Everyone in the workspace can open it, and [who may write in it](collaboration.md#visibility-and-session-roles) is as for any session.
- **Not started**: if the app stopped or the host didn't answer, the card says so, and **Start** tries again. Only the person who wrote the message can.

Changing a message starts no agent, and one that started already keeps the task it had. Secrets that Pikibun recognizes are hidden in messages, as in sessions, but the host keeps what was typed: change a secret you posted by mistake.

## Tool groups

A message in a session runs only the tools both the session owner's **tool group** and its sender's have, whatever access it uses. The owner's group bounds what anyone runs in their sessions, and nobody borrows the owner's tools by writing in their session: a collaborator's message to an admin's session doesn't merge pull requests, and a member with a session role of Collaborator doesn't push to other branches there. The owner's own messages and scheduled prompts run with the owner's group alone. A tool outside it isn't offered to the agent for that message, and a call to it is refused by the session's host, for files and commands and for pushes, GitHub comments, issues and merges, schedules, other sessions and document sources alike. Changes take effect on a session's next tool call, within half a minute of reaching its host.

Each member's sessions get the tools of their role, unless an owner or admin puts them in a group of the workspace's own:

| Role | Tools of their sessions |
|---|---|
| Owner, admin | Every tool |
| Collaborator | Every tool but merging pull requests (`github_merge`), putting web apps online (`tunnel`) and managing the workspace (`workspace`) |
| Member | Work in the sandbox: the file tools, `git` (commits and pushes to the session branch), `node`, `python`, `rust`, `go`, `dotnet`, `make`, `browser`, reading GitHub (`github_read`) and document sources (`source_read`), and proposing notes for the workspace's memory (`memory`). No `git_push` to other branches or pull requests, GitHub comments, issues or merges, `schedule`, `sessions`, `workspace` or `tunnel` |
| Viewer | Reading files (viewers don't start sessions) |

Owners and admins create groups under **Workspaces →** the workspace **→ Tools → Who can use what → New group**: a name and the tools it has, from Pikibun's own session tools. They then pick each member's group under **Members' tools**, or **(role)** to go back to the role's tools. A group replaces the role's tools: it can give a member more than their role, or less. Admins choose the group of collaborators, members and viewers. An owner or an admin is put only in a group an owner made for owners and admins, which holds no other member, as it limits what admins run; **New group** makes no such group, so in the app owners and admins keep every tool. Deleting a group sends its members back to their role's tools, and a member who leaves the workspace leaves their group. A member's group stays when their role changes among collaborator, member and viewer, as it replaces the role's tools: put them back on **(role)** to follow their new role. `find` has no box of its own: a group with **Search files** (`grep`) finds files too, and one without it doesn't. Pikibun's retired tools, such as `bash`, which sessions pinned to old agent versions may still have, stay only in sessions whose owner has every tool. The groups, and the group each member is in, are settings in the workspace's log.

Tool groups cover Pikibun's own tools. The tools of other extensions are switched for everyone under **Extensions**. A host reads each member's group from its own copy of the workspace's log, so a change counts on a host once it has reached it: a host that was off decides from what it knew until it next syncs.

For collaborators, members and viewers, managing someone else's session takes a session role from its owner.

## Schedules

A workspace schedule starts a new session on a schedule, as its owner, with its message as that session's first: a nightly test run, issue triage every morning, a weekly dependency report. Each run is a fresh session, so runs never wait for one another or for anyone's open session. They are listed under **Workspaces →** the workspace **→ Agents → Schedules** (**New schedule**, **Pause**/**Resume**, **Run now**, **Edit**, **Delete**, **Open last session**), with whom each runs as; every member sees them. To wake an existing session on a schedule instead, give it a [scheduled prompt](sessions.md#scheduled-prompts).

Schedules are kept in the workspace's database, beside its [memory](extensions.md#workspace-memory-pikimemory). One host keeps that database: a member offers one of their hosts under **Sessions → Database**, and an owner or admin chooses it. That host checks every 30 seconds for schedules that are due, and asks the host each one names to start its session. A workspace where no host keeps the database has no schedules (**New schedule** isn't offered), and none run while the host that keeps it is off. It sends a sealed copy of the database to the workspace's owners' hosts each day, and a host chosen later starts from the newest copy it finds.

- **When** and **Access**: as for a session's [scheduled prompts](sessions.md#scheduled-prompts): a cron expression in a time zone, runs at least 5 minutes apart, and **Act** or **Read only**.
- **Model** and **Reasoning**: each schedule starts its sessions on a model it names, on the host that offers it, at a reasoning level that host offers it at, or at the level the host starts it at. That host must take its owner's sessions: one of the owner's own hosts, or one [shared with the workspace](hosts.md#sharing-a-host). Where that is a different host, the host keeping the database asks it as the schedule's owner. It may do that for its own person, and for another member once they let it act for them (`pikibun mesh serve HOST`, or **Trust with my account** on that host under **Machines → Shared with you**). A run that is refused (the host no longer takes its owner's sessions or no longer offers the model, or the keeping host may not act for the owner) starts nothing, and the schedule pauses and says why. A run its host doesn't take for another reason, such as being off, is tried again every 5 minutes for an hour, then recorded as missed, and the schedule waits for its next time.
- **When its run is done**: **Archive the session** (the default) makes each new session one-shot: once its run is done, the session's host archives it. It stays in the list as archived and opens to read, and **Unarchive** keeps it open from then on. **Keep it open** leaves every new session open until someone archives it. A session that takes no message is archived again.
- **Who makes and changes them**: members who may start sessions (not viewers) make schedules, at most 50 each in a workspace, and manage their own. The workspace's owners and admins manage every schedule. Changing someone else's schedule (anything but pausing or resuming it) makes it the changer's: from then on its runs act as them, with their tool group, Git accounts and hosts, so nobody's runs act on words someone else wrote. The form says so before you save.
- **Owners who can't run them**: a run whose owner has left the workspace or become a viewer starts nothing; the schedule pauses and says why. An owner or admin can take it over and resume it.
- **Made from a session**: a schedule a session's agent made with its `schedule` tool (`run_in: child`) starts a new session under that one for each run, but it isn't kept here: the session's host keeps it and runs it, and it shows in that session's **Schedules** tab, not on this page. While it names no model it starts its sessions on that session's current model and reasoning level, and it falls back on those when its own model is gone (`model_unavailable`, with the run going ahead) or where the workspace no longer lets agents choose (`child_models_disabled`). A person's such schedules keep at most 20 sessions open in a workspace on one host: once 20 aren't archived, a run starts none and says so, until some are archived.
- **Made by an agent**: a session's agent makes one here with its `schedule` tool's `run_in: workspace`, as its owner, as **New schedule** does: it remembers no session, and runs on that session's host, on the model the agent names or else the session's current model and reasoning level.
- Each run's session is titled with the schedule's name and the time it started. The schedule shows when it last ran, the session it started (**Open last session**) and, where a run failed, why. See [a workspace's schedules](design/mesh-brought-back.md#phase-4-a-workspaces-schedules) for the design.

## Deleting a workspace

Nobody deletes a workspace: every member's devices keep its log, and there is no Pikibun server to delete it from. **General → Delete…**, the **Deleted workspaces** list, restoring a workspace and deleting one for good went with the Pikibun server. What there is instead:

- **Leave**, for everyone but its first owner (**Overview → Leave → Leave…**, or `pikibun mesh leave WORKSPACE` on a host): you stop being a member, and the workspace's hosts stop answering you once they hear of it. An owner or admin invites you again if you want to come back.
- **Hand over**, for its first owner, whom nobody removes (**Overview → Hand over → Hand over…**, or `pikibun mesh hand-over WORKSPACE MEMBER` on a host): the member you choose becomes its first owner, and you stay as an admin (on a host, `--role` gives you another role, and `none` leaves). The workspace continues as a new log, which its hosts and members follow. This can't be taken back.

To put a workspace out of the way without leaving it, choose **Hide** in its menu in the list of workspaces.

## Managing the workspace from a session

Ask the agent. With [Workspace management](extensions.md#workspace-management-pikiworkspace) (`piki:workspace`), which new workspaces start with, a session's agent reads the workspace's settings and, for a message you send yourself in your own session on your own host, changes them with your role: its agents, session settings, members' roles, repositories, extensions and network access. It changes your own profile the same way. From a [personal session](#your-private-workspace) it manages any of your workspaces, so one message can change several. Everything else is on the workspace's page, or `pikibun mesh` on a host (see [Hosts](hosts.md#starting-one-and-whose-it-is)).

## Your private workspace

There is no private workspace any more: your **Personal** sessions take its place. They are in no workspace, and only your own hosts and devices have anything to do with them.

- They are listed first, as **Personal**, whatever your order, and can't be hidden. They have no page: they have no members, sources, tool groups or settings of their own, and every setting takes its default.
- They run only on your own hosts, and a host answers only your own devices about them. Anyone else, a member of one of your workspaces included, is told the host has no such session.
- A personal session always runs [directly on the host](hosts.md#sessions-on-the-host), without the sandbox, with [your own environment](hosts.md#the-owners-own-environment) (your `HOME`, ssh agent and Git configuration). There is no sandbox to choose, and a session its agent starts runs on the host too. To keep work off your host, start the session in a workspace and choose **Where it runs → Sandbox**.
- They start with the extensions [a new workspace starts with](#what-a-new-workspace-starts-with).
- They need no source: an agent starts in an empty worktree and works on what you give it, or on what it clones itself.
- There, a session can run commands as root with `sudo -A`: sudo asks for your password in Pikibun, in a box of its own beside the chat box, each time it needs it (see [sudo asks you](hosts.md#sessions-on-the-host)).
- A browser only reads them: it lists, follows and exports them, and neither starts one nor sends one a message. An app or a host of yours does that.
- A personal session isn't moved to another host, and no host makes one from another host's backup.

To work with other people, create a workspace with **New workspace**. See [Personal sessions](design/mesh-personal-sessions.md) for how they work.

## Managing every session

The workspace's owners and admins manage every session in it without a session role. On a session they don't own they hold `read`, `ask`, `write` and `manage`, so they can:

- open it from their session lists, follow it, send side asks and shared messages, stop its work and browse its **Files**;
- **Rename**, **Archive** and **Unarchive** it, and turn its **Full tool output** on or off;
- give workspace members session roles up to **Collaborator** and remove anyone's, under **Details → People → Session roles**;
- **Turn off** its share link.

Everything that acts as the session's owner, or takes their work out of the session, stays theirs. Its tools run as the owner, with their Git accounts, for whoever may send it messages, but only those both the owner's tool group and the sender's have. Only the owner schedules prompts, restarts, backs up, restores or moves the session, and creates or copies its share link; anyone who reads it can [export it](hosts.md#exports). The session's host records every change a manager makes in the session's activity, under their own name. Demoting an admin, or removing them, takes all of this away on each host once it hears of it.

## Invitations and requests to join

Owners and admins bring someone in by an invitation, or let people ask to join by the workspace's link. The invite link of a Pikibun server, **Add member** by a user ID and **Your requests to join** went with the Pikibun server.

**An invitation** is a code for one person. Under **Members → Invite**, choose a role, then **Show a code** (on a host, `pikibun mesh invite WORKSPACE --role ROLE`). It works once, for fifteen minutes, and whoever uses it first becomes that member. The device that showed it answers for it, so keep Pikibun open there until they have joined. They open its link, scan it, or paste the code under **Workspaces → Join by a code**; a host joins with `pikibun mesh join CODE`. Admins invite collaborators, members and viewers; only an owner invites an admin.

**Requests to join** are off until an owner or admin turns them on, under **Network → Network → Requests to join** (on a host, `pikibun mesh requests WORKSPACE --open`, and `--close` to stop). **Link** then shows the workspace's link (`pikibun mesh link WORKSPACE`), which names the workspace and where its owners' and admins' hosts are reached. Whoever has it pastes it under **Join by a code** and chooses **Ask to join** (`pikibun mesh join LINK` on a host). Someone who asked is not a member: they see nothing of the workspace until an owner or admin lets them in.

- The link isn't secret and lets nobody in by itself. A request shows a name its sender chose, which nothing verifies, so admit only people you recognize.
- Requests are kept by the owners' and admins' hosts, not in the workspace's log: **Who waits** asks those hosts, so a host that is off shows none of the requests it keeps. Each host keeps at most 64 waiting, for seven days.
- An owner or admin picks a role under **Admit as** and chooses **Admit**, or **Refuse** (`pikibun mesh admit WORKSPACE PERSON --role ROLE`, `pikibun mesh refuse WORKSPACE PERSON`). Admins admit people with the roles below their own; only an owner admits someone as an admin.
- Whoever asked learns the answer the next time they ask with the same link.
- **Turn off** stops requests: people then join by an invitation only.

A workspace's first owner is whoever founded it or was handed it, and nobody removes them. It can have more owners: an owner makes a member an owner with `pikibun mesh role WORKSPACE MEMBER owner` on a host, while the app gives roles up to admin. Nobody changes an equal or a senior. Nobody administers Pikibun's network: a workspace's owners and admins manage only their workspace, and each person removes their own devices. Membership alone grants no GitHub access, no tool use and no access to anyone's host; it shows every session of the workspace. Once a host hears that a member was removed, it answers them nothing, whatever session roles they held; until then it decides from what it knew (`pikibun mesh allowed` on a host lists what it allowed in between). Sessions they own are not reassigned, and nobody, the workspace's owners and admins included, can open them while their owner isn't a member.
