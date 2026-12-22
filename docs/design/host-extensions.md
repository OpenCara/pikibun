# Extensions

> **From before the mesh.** This note describes Pikibun with a Pikibun server. [Pikibun as a mesh](mesh.md) replaces that server, and [what went with it](mesh.md#what-went-with-the-pikibun-server) says what of this is gone. What a host itself does, in its sandbox and with its sessions, is as described here unless a mesh note says otherwise.

> Approvals were removed: nothing in a session waits for a person's approval any more. A call runs, as [What a session may do](../approvals.md) describes, or is refused. What this document says about approval cards, permission requests and Auto-approve describes the design before that.

Pi on a workstation is extended with extensions: modules that add tools, react to the agent's events and change its
prompt. Sessions in Pikibun run on `@earendil-works/pi-durable`, not on `pi-coding-agent`'s agent session, so none of
those load today: the runner installs one pi-durable extension of its own (`workspace-tools`, see `Session.buildTools`).

With this design a **workspace** chooses Pi extensions for its sessions, each pinned to an exact version, and each
**host** installs them, from Pikibun or from its command line. A session runs with exactly the workspace's extensions
its host has.

## Decisions

1. **Pi's extensions, as they are.** Extensions load through `pi-coding-agent`'s own loader (TypeScript, `pi` manifests,
   its bundled modules), in a session context like Pi's print mode (`hasUI: false`). Pikibun maps what pi-durable can do
   and turns UI, commands and the rest into no-ops. There is no Pikibun-specific API to port to.
2. **The workspace decides.** Its owners and admins add extensions (npm `name@version` or a Git commit), turn them on or
   off, and set their settings. Sessions run with the workspace's enabled extensions that their host has at that exact
   version, and no others.
3. **Hosts install, the host owner clicks.** Only the host's owner installs, updates or removes an extension on the host:
   from its page in Pikibun, where extensions a workspace uses but the host lacks show an **Install** button, or with
   `pikibun extensions` on the machine. Every install is pinned, runs no npm scripts, and is audited.
4. **In a process of their own.** Each session's installed extensions run in a process of their own, which a timeout or
   a crash ends without the connector; on Linux and macOS, in a sandboxed session, inside the session's sandbox and behind its
   egress proxy ([extension-isolation.md](extension-isolation.md)). Pikibun's own extensions built into the connector
   run in it. Modules are
   found as Pi finds them: a directory a package's `pi.extensions` names loads its `index.ts`/`index.js` alone when it
   has one, so CLIs bundled next to it (which may exit the process) never load.
5. **Approval by default.** An extension tool call is decided like `host_bash`, by the host's owner or a member granted
   host commands. It runs without approval only where the workspace set the extension's tools to automatic **and** the
   host's owner lets workspaces do that on their host (off by default).
6. **Dev mode.** An extension installed from a local path on the host isn't something a workspace can name: it runs only
   in the host owner's own sessions on that host, in every workspace, marked as a dev extension.
7. **Missing means without.** A session on a host that lacks one of the workspace's enabled extensions, or has another
   version, starts without it and says so. One the host's owner requires is the exception (rule 11).
8. **Settings per workspace.** An extension's settings are its Pi flags (`registerFlag`); the workspace sets their values.
   Secrets never go there: the extension reads them on the host (its environment, files, or Pi's `auth.json`), which the
   host's owner sets up. In the sandbox, where the host's files aren't, the owner shares the files an extension reads
   ([extension-files.md](extension-files.md)).
9. **Web tools are extensions.** Pikibun's own `web_fetch` and `web_search` are retired (`retiredToolNames`): no session
   offers them, the server's `WEB_SEARCH` provider and the workspace's **Web search** setting are gone, and older
   connectors' searches are refused (410). An extension may register tools with retired names, so a Pi web search
   extension provides `web_search` as it does in Pi. Unlike `web_fetch`, an extension's requests aren't confined by the
   workspace's network access where the extension runs outside the sandbox; in a sandboxed session on Linux or macOS they are
   ([extension-isolation.md](extension-isolation.md)).
10. **Pi's built-ins, from the host's configuration.** Pi ships built-in extensions (pi-coding-agent's `builtInExtensions`).
   A host's owner and admins turn them on for every session on the host, in every workspace
   (`HostConfig.builtinExtensions`, Host → Extensions), with nothing to install. Pikibun runs pi-durable's own versions,
   because Pi's call other tools through the coding agent's loop (`ctx.executeTool`), which Pikibun doesn't run. Today
   that is **code mode** (`pi:codemode`, from `@earendil-works/pi-durable/codemode`) and **tool search**
   (`pi:tool-search`, from `@earendil-works/pi-durable/tool-search`, on by default but a host can turn it off; see
   [Built-in extensions](#built-in-extensions)). Pi's others have no counterpart: `mcp` and `llama.cpp` register MCP
   servers and providers (ignored, see below).
11. **Popular ones, off.** Every workspace starts with `pi-web-access`, `pi-web-search` and `cc-safety-net`, pinned, turned
    off, tools on approval (`defaultWorkspaceExtensions`); migration sqlite/0049 (postgres/0042) added them to existing
    workspaces after their own, except where a workspace already used the package or was at its limit. It starts with
    Pikibun's `piki:prompt-audit` and `piki:context-files` too, turned off; migration sqlite/0064 (postgres/0057) added
    them to existing workspaces the same way, counting, like the extensions page, none of Pikibun's session-tool
    extensions against the limit. Since [open defaults](security-rationale.md#open-defaults) a new workspace also
    starts with Pikibun's starter set, turned on (`starterWorkspaceExtensions`: `piki:context-files` and the session
    tools `piki:git`, `piki:node`, `piki:python`, `piki:schedule`, `piki:sessions`, `piki:workspace`,
    `piki:artifacts` and `piki:skills`), listed after the ones above; the third-party packages and the prompt audit
    stay off. Existing workspaces keep what they have.

11. **The host's owner requires extensions.** A host's owner can require any extension the host has, Pikibun's own
   (`piki:<name>`) or an installed one, of every session on it, with settings of their own
   (`HostConfig.requiredExtensions`, owner only, Host → Extensions → **Require of every session**). Sessions run them first,
   whatever their workspace chose and in its owner's sessions too, in place of a workspace's version of the same package;
   their tools are approved as rule 5 says, never automatic. A session whose host can't run one (not installed at that
   version, not built into its connector, failing to load, or with a module that does) takes no messages until it can,
   and each message is checked again as it starts: a guard the host's owner counts on never silently drops out. The
   connector keeps what it last heard was required through any outage of the control plane (`HostConfigSource.required`),
   and until it has heard once, its sessions take no messages. Connectors that do this advertise `requiredExtensions`. This is how a host guards
   itself: `piki:prompt-audit` ([Pikibun's extensions](piki-extensions.md)) on messages, a tool-call guard such as
   `npm:cc-safety-net` on what runs.

## Compatibility

Pikibun runs each extension's factory with `pi-coding-agent`'s loader once per session, so module state and closures are
the session's own, then maps what it registered:

| Pi | In Pikibun |
|---|---|
| `registerTool` | A pi-durable tool (`execute(toolCallId, params, signal, onUpdate, ctx)`), under rule 5. `onUpdate` is ignored. A tool named like one of Pikibun's own is ignored, unless that one is retired (`web_fetch`, `web_search`, …). A tool registered once the extension runs (in `session_start`, say) is offered from the session's next message, up to 32 of them (one dropped as it loaded, such as one over the module's limit, stays dropped); a tool registered again with another schema or guidance is offered as changed; the host's page lists only those registered as it loads. Its `promptSnippet` and `promptGuidelines` go in the extension's prompt section, as Pi puts them in its tools and guidelines. Its `namespace` is its code-mode namespace (pi-durable 1.9.1's `ToolRegistration.namespace`), where no other namespace has that name ([below](#built-in-extensions)) |
| `registerPendingNamespace`, `getPendingNamespaces` | Kept in the extension's own runtime, as in Pi, and nothing more: a session offers an extension's tools from its next message, never in the middle of one, so a namespace is never declared pending to code mode, where a script would wait a minute for tools that can't come until the next message. The tools it registers once ready are offered then, in the namespace they declare |
| `before_agent_start` | Run once per message with its prompt; a returned `systemPrompt` (appended to the empty base it gets) and `message` become a prompt section |
| `context` | `GenerationHooks.beforeRequest` |
| `input` | On each message or side ask once it is queued, before it starts (`Session.screen`, `SessionExtensions.input`), beside the session's work: the connector answers one request at a time, so a handler that asks a model never holds up another session's request. The message and those queued behind it wait for it. `transform` changes what runs, `handled` refuses it: it ends `refused`, shown in the transcript (`workspace.run-refused`) with the source's last `ctx.ui.notify` text. `source` is `interactive` for the host owner's own messages and `rpc` for everyone else's. A handler that throws or takes over a minute refuses the message; a restart while one runs screens the message again |
| `tool_call` | `ToolHooks.beforeTool`: `block`/`reason`, and changes made to `event.input` |
| `tool_result` | `ToolHooks.afterTool`: `content`, `isError`, `details` |
| `turn_start`, `turn_end` | Before each model request, `GenerationHooks.afterTools` (results ignored) |
| `message_end` | `GenerationHooks.afterResponse` (replacing the message is ignored) |
| `tool_execution_start`, `tool_execution_end` | Around each tool call |
| `agent_start`, `agent_end`, `agent_settled` | When a message starts and ends |
| `agent_before_settle` | `GenerationHooks.onYield`: `continue` sends one more turn |
| `session_before_compact` | `CompactionHooks.beforeCompact`: `cancel`, or `compaction.summary` |
| `session_start`, `session_shutdown` | When the session opens and closes |
| `resources_discover`, `pi.skills` | Its skills: before each message that may act (never for a view, a side ask or a Read-only message), with the package's own (`pi.skills`, or its `skills/` folder), copied into the worktree's `.pikibun/skills` and listed for the model ([skills](skills.md#phase-2-skills-that-extensions-ship-as-built)). The prompt and theme paths it returns are ignored |
| `registerFlag`, `getFlag` | The extension's settings, set by the workspace |
| `exec` | Runs on the host, in the session's worktree |
| `ctx.cwd`, `ctx.signal`, `ctx.model`, `getThinkingLevel` | The session's worktree on the host, the call's signal, and the model and reasoning level of the message running (a message may switch them) |
| `registerCommand` | A [slash command](slash-commands.md#commands-the-host-runs) of the session: the handler runs with Pi's command context, its `ctx.ui.notify` is the command's line in the transcript and its `sendUserMessage` the message sent in its place |
| `ctx.ui.notify` elsewhere | At `warning` or `error`, a line in the host's log naming the session and the extension, up to 50 per extension process; otherwise nothing |
| `appendEntry`, `ctx.sessionManager` | The extension's own entries, kept in a document of the session per package (`ExtensionEntries`, `extensions/entries.ts`) and handed back before `session_start` in a session manager that holds nothing else: no messages, no other extension's entries. Bounded: 64 KB of JSON an entry, the newest 256 entries and 1 MB per extension ([extension isolation](extension-isolation.md#entries-an-extension-keeps)) |
| `appendUsage` | Usage the session's messages don't carry, such as a subagent's: the record (`kind`, `provider`, `model`, `usage`, `note`) is checked on the host (`extensions/usage.ts`: names of at most 256 printable characters, finite non-negative token counts and costs, totals filled in when left out) and added to the session's usage (`UsageDoc`) under `provider/model`, as an extension's own model calls are, with a line in the host's log. At most 600 records an hour per extension in a session; a refused record is said once in the host's log |
| `sendUserMessage` while a message runs | Up to 8 texts, sent as one more turn of that message when it would settle (`GenerationHooks.onYield`, as `agent_before_settle`'s `continue`); never a run of its own ([why](security-rationale.md#what-an-extension-keeps-and-sends)) |
| `ctx.ui.*`, shortcuts, renderers, `setActiveTools`, `setModel`, `sendMessage`, `sendUserMessage` outside a command or a running message, session names and labels | No-ops, as in print mode; listed on the host's page |
| `registerProvider` | Ignored in sessions, and listed on the host's page as unsupported. The host offers the provider's models where its owner marked the extension (**Provide models**): the connector applies the registrations made as the extension loads to its own `ModelRuntime` ([extension models](extension-models.md)) |
| `registerMcpServer`, `registerVirtualModel`, provider-request events, `session_before_switch`/`fork`/`tree`, `user_bash` | Ignored; listed on the host's page as unsupported |

The host's page shows, per extension, which of its registrations work, are no-ops or are ignored, so a workspace can
tell what it gets. An installed extension's `ctx.modelRegistry` lists the host's models but calls none
([extension-isolation.md](extension-isolation.md)); Pikibun's own extensions get the host's registry.

Extensions written directly against pi-durable (`defineExtension`) are libraries without a plugin contract (their own
options and lifecycle), so a workspace can't name one. Pikibun wraps the useful ones itself as built-ins (rule 10).

## Built-in extensions

- `HostConfig.builtinExtensions` lists the names the host runs (`pi:<name>`, beside Pikibun's own `piki:<name>`; reads
  also take the bare names saved before, which migrations `0048`/`0041` rename), in the catalog's order (`builtinExtensions` in
  `packages/shared/src/host-config.ts`). A host with no saved configuration runs `newHostBuiltinExtensions` (tool search),
  and migrations sqlite `0097`/postgres `0090` added tool search to the hosts configured before; a connector without a
  configuration from the control plane (`defaultHostConfig`) runs none. It is saved as `connector_configs.builtin_extensions_json`
  (sqlite `0047`, postgres `0040`) and read by the connector with the rest of the configuration, every 30 seconds. A
  connector drops names it doesn't ship rather than the whole configuration, and so does the control plane for stored
  names it no longer ships. Connectors that run them advertise `builtinExtensions`.
- A session installs every built-in in its registry when it opens, so a script it resumes finds its tool. Each shared
  message selects the ones the configuration turns on, after the workspace's extensions; one steps aside where a
  workspace extension of that message offers a tool by its name, as Pi's built-ins do (`extensions/builtin.ts`).
- **Code mode**: `createCodemodeExtension` with a QuickJS sandbox per session (`LimitedCodemodeSandbox`), 256 MiB per
  script, at most 2 scripts at once per session and 8 per connector (another is refused), and `models: false`.
  pi-codemode's `start()` sets no deadline unless the script asks for `timeout_ms`, so the sandbox stops a VM that has
  computed for 120 seconds in all (from its start and each delivered result until `onIdle`). That ends the script as a
  time-out, not an abort, which the tool would take for a closed sandbox. Time the script's calls take, approvals
  included, doesn't count. Pikibun gives the harness no execution environment, so the tool gets one of its own that
  writes only its full text output, into the worktree's `codemode-output/` as the message's sender (`writeFile`, the file
  tools' rules), except in Read-only messages; images still reach the model but aren't saved. Scripts call the conversation's callable
  tools as nested calls through the harness, so each one is permitted, approved (`extension.tool` cards included) and
  refused in Read-only messages exactly as the model's own call would be. Scripts survive a restart (pi-durable's
  journal). The script itself runs outside the OS sandbox, in a worker thread of the connector, but QuickJS gives it no
  Node, file system, network or timers.
- **Tool search** (`pi:tool-search`, issue #343 step 3): the switch for tool deferral, on by default and not `core`,
  so a host's owner or admins can turn it off under Host → Extensions like any built-in.
  - *Off*, nothing changes: the extension isn't installed in the session's registry, no tool is marked deferred, and a
    message's tools, extensions and instructions are what they were, so the request's tool list and system prompt are
    byte for byte the same (`tests/tool-deferral.test.ts`).
  - *On*, a shared message selects pi-durable's `tool_search` extension and, last, `pikibun-deferred-tools`
    (`deferredToolsExtension` in `extensions/builtin.ts`): copies of the message's enabled tools, Pikibun's own,
    defined and extensions' alike, marked `deferred: true`, except those every session uses (`upFrontTools`: the file
    tools, git, git_push and the github_* tools, gh, python, node, codemode and tool_search). A tool belongs to the last
    selected extension that provides it, so the copies replace the originals; they keep their `execute`, so a loaded
    tool refuses in a Read-only message, or as switched off, unavailable or outside the sender's tool group, with the
    same words as before. A tool the message doesn't enable (the tunnel where the host can't run one, the browser
    outside the Linux sandbox) stays off: `tool_search` searches only the enabled deferred tools, and a call to one
    still ends `tool_unavailable` as before. The decision is by name only, not by what the conversation did, so it is
    the same for every message and the prompt cache holds; the languages left out are those Pikibun can't tell are
    used (rust, go, dotnet, make), which the model loads once it needs them.
  - *Loading* is pi-durable's: `tool_search` ranks the deferred tools with BM25 and calls `control.addTools`, which
    appends the names to the conversation's `modelTools.add`. Loaded tools follow the others in load order, and
    pi-durable places the change as a system entry after the context, so the earlier request stays a prefix of the
    next one and the cache isn't invalidated ([cache warming](cache-warming.md)). Code mode's section lists the
    namespaces of deferred tools with the others; scripts still call them and look them up with `api()` or
    `searchTools()`.
  - *What survives*: `modelTools` is the conversation's stored agent state, so loaded tools stay through a restart
    (the session also installs both extensions when it opens with the switch on, for a run it resumes), a compaction
    and going back to an earlier message (pi-durable's fork keeps the agent as of the entry). A fork into a new session copies only the transcript, so the new session reads the tools its
    `tool_search` results loaded (`loadedToolNames`) and loads them again. Turned off later, the stored names have no
    effect: the tools are offered as before.
- **Code mode's namespaces** (`apps/runner/src/session/namespaces.ts`). The `codemode` prompt section lists the
  namespaces of the tools scripts can call (pi-durable's `Extension.namespace` and, since 1.9.1, a tool's own
  `ToolRegistration.namespace`), one line each, `- <name>: <description>`, and no declarations (pi-durable 1.9's
  `inlineBudget` of 0); scripts look a namespace's or a tool's declarations up with `api()` before they first call it,
  and still have `describeNamespace()` and `searchTools(q, { namespace })`.
  Pikibun's own tools fall into `files`, `programs` (git, python and every program tool, the control plane's
  included), `github` (the github_* tools and git_push), `sessions` (sessions, schedule), `browser` (browser, tunnel),
  `artifacts`, `documents` (source_read) and `workspace`. Each is an extension of its own, `workspace-tools:<name>`,
  holding only those tools; `workspace-tools` still holds every tool and the hooks (renamed tools, cache warming), so
  the hooks run once and a conversation stored before, which names only `workspace-tools`, keeps its tools. A tool
  belongs to the first selected extension that names it, so the namespace extensions come first. A message selects
  only those with a tool on, so a namespace with nothing to call isn't listed; namespaces are listed by name, and the
  extensions are made again only when the session's tools change, so the section stays the same from turn to turn
  for the prompt cache. A remote MCP server's tools (route `mcp/<prefix>/...`) get a namespace named as the server
  is (`remoteServers` in the workspace's extensions answer, from connectors that ask for `remoteTools`), or
  `mcp_<prefix>` where that name is taken or the control plane predates it. A workspace Pi extension with tools
  gets its package's name and description, unless another namespace has that name; `piki:gh` joins `github`, and
  `piki:glab` and `piki:azure-cli` are `gitlab` and `azure`. A Pi tool that declares its own `namespace` (Pi's
  `ToolDefinition.namespace`: one extension's tools in several namespaces, one per server, say) keeps it, its name
  and description cleaned to a line each and its `instructions` (which `api()` returns) to 4,000 characters, unless
  Pikibun's own, a remote MCP server's or an earlier extension's namespace has that name: then the tool joins its
  package's (`claimNamespaces`, `declaredNamespace`). The package's own namespace is declared only for the tools that
  have none of their own, so an extension whose tools all have theirs lists no empty namespace. Variants of one extension that differ only in their
  namespace share a registry name, so a selection hands the session a cached variant to install again whenever another
  was installed under its name since.
- The session view lists the built-ins the next message gets (`SessionView.extensions.builtin`).

## Installing

On the host, or from its page (owner only):

```sh
npx pikibun@latest extensions add npm:@ollama/pi-web-search@0.0.5
npx pikibun@latest extensions add git:github.com/acme/search@<40-character commit>
npx pikibun@latest extensions add ./my-extension.ts          # dev mode: the host owner's own sessions only
npx pikibun@latest extensions list
npx pikibun@latest extensions remove @ollama/pi-web-search@0.0.5
```

Each source installs into its own directory, `<state-dir>/extensions/packages/<digest>/`, so two versions can sit side by
side and a new one loads without restarting the connector (Node caches modules by path). npm runs no install scripts,
installs no peer dependencies (the loader provides `pi-coding-agent`, `pi-ai`, `pi-tui` and `typebox`, as Pi does), and
fetches no Git dependencies of the extension's own; `package-lock.json` keeps the integrity of what was installed.

From Pikibun, the host's owner's **Install** (or **Update**, **Remove**) is recorded as a request for the host. The
connector syncs every 30 seconds (`POST /api/connectors/self/extensions`): it reports what is installed and how its last
requests went, and the answer lists the requests still to carry out, which it does at once and reports again. So nothing
reaches the host over its connection but its own sync, and a request made while it is offline waits for it.
`pikibun connect --no-remote-installs` refuses them; installs made with `pikibun extensions` meanwhile are picked up at
the next sync.
The connector already takes the control plane's word on who approved a host command, so an install the host's owner
starts in Pikibun asks for the same trust; it is recorded in the audit log.

The same answer carries `managed`, the control plane release's pins of Pikibun's own hook packages
([extension loading](extension-loading.md), decisions 2 to 9). A connector started with `--managed-extensions` installs
the pinned version into `<state-dir>/extensions/managed/<digest>/`, indexed in `managed.json` beside `sources.json`,
checks its lock file against the pin, and runs the newest of it, the newest managed version it has run before (which
the index marks) and its bundled copy of that `piki:` source. Managed packages
aren't installed sources: they don't count among the 64, `pikibun extensions remove` refuses them, and the report names
them by their `piki:` source with the package's `version`. `--no-remote-installs` refuses them too.

## Where things show

- **Workspace → Extensions** (owners and admins edit, members read): the workspace's extensions, each with its source,
  its description and the tools it offers (as the first host that has it at that version reports them, or the catalogue
  for Pikibun's own), **Enabled**, **Tools** (approval, automatic) and settings; per host shared with the workspace,
  whether it has each one (installed, missing, other version). Above them, **Tools sessions can use**: the session's own
  tools that are on, the core built-ins (`codemode`) and the enabled extensions' tools, with names settled as sessions
  settle them (`settleToolNames`: the session's own first, then the workspace's order; an extension's tool replaces a
  built-in's), computed in the app from the same response (`packages/shared/src/workspace-tools.ts`).
- **Host → Configuration → Extensions**: Pi's built-in extensions, each with an **Every session** switch for the owner and
  admins; what the host has installed and what each offers or ignores; the owner's **Install**, **Update**, **Remove**; **Let workspaces run extension tools without approval** (owner only). Per workspace
  the host is shared with, extensions it uses that the host lacks, with **Install** or **Update** for the owner.
- **Session**: the extensions it runs with, dev ones marked, and the workspace's enabled ones its host lacks.
- **Approval card** `extension.tool`: the extension, tool and exact arguments, decided like a host command.

## Data and routes

- `workspace_extensions`: workspace, source (normalized `npm:<name>@<version>` or `git:<url>@<commit>[#<directory>]`), package key
  (`npm:<name>` or `git:<url>[#<directory>]`, unique per workspace), enabled, tools mode, settings JSON, who changed it and when.
- `connector_extensions`: what the connector last reported (installed sources and their loaded extensions). Its dev
  extensions (their paths are the owner's files) are shown to the host's owner only.
- `connector_extension_settings.automatic_tools`: the host owner's switch.
- `connector_extension_requests`: the host owner's install and remove requests, with their outcome once reported.
- Connector → control plane: `POST /api/connectors/self/extensions` (ExtensionsSync: the report and request results;
  the answer lists pending requests), on connect and every 30 seconds; `POST /api/connectors/self/extensions/workspace`
  (WorkspaceExtensionsAnswer: one workspace's extensions and the host owner's switch), asked at most every 30 seconds
  per workspace, so changes reach running sessions from their next message.
- Apps → control plane: `GET /api/workspaces/:id/extensions` (members: the list and where each host stands),
  `PUT` (an extension, by package: a new version keeps its place) and `DELETE ?source=` (owners and admins);
  `GET /api/connectors/:id/extensions` (the host's owner and admins: its report, requests, and its workspaces'
  extensions it lacks), `POST /api/connectors/:id/extensions/requests` (`{ action, source }`, owner only) and
  `PATCH /api/connectors/:id/extensions` (`{ automaticTools }`, owner only).
- An `extension.tool` card is reviewed against the session: an enabled extension of its workspace, or a dev extension
  in its host owner's own session.

## In the runner

- `extensions/store.ts` installs; `extensions/load.ts` loads sources through `discoverAndLoadExtensions` and summarizes
  them; `extensions/adapter.ts` builds one session's pi-durable extension per source.
- A session loads the extensions that apply when it opens and installs them next to `workspace-tools`. Each message
  selects the ones that apply now (`configure({ extensions, tools })` in `applyOptions`) and runs `before_agent_start`;
  every tool and hook also checks before it runs, so turning one off stops its next use.
- An extension tool's call is refused in a Read-only message, otherwise an `extension.tool` card
  (`{ kind, extension, tool, arguments, digest }`) unless its tools run automatically. Its intent is committed before it
  runs; one interrupted mid-way isn't replayed. It stops at the host's command time limit.
- A hook that throws or times out is skipped and logged on the host, except `tool_call`, where it blocks the call.
- **Safe mode** (`HostExtensions` with `builtinOnly`, from the app's `safeMode` start after a host crashed three times:
  [hosts survive a bad update](host-supervision.md)) loads only Pikibun's own extensions at the version the connector
  bundles, beside Pi's built-ins: no installed source, managed copy or cached package, so workspaces' extensions are
  missing on that host, and one its owner requires keeps its sessions from taking messages until it starts normally. Installs are
  refused until it starts normally; removals are carried out.

## Status

| Part | State |
|---|---|
| Install store, loader and adapter through Pi's loader, `pikibun extensions` | Done |
| Sessions: selection, `before_agent_start`, lifecycle events, `extension.tool` cards; connector sync and installs | Done (`session.ts`, `extensions/host.ts`, `connector.ts`) |
| Control plane: tables, routes, owner/admin rules, connector reports, remote installs, audit | Done (`apps/server/src/extensions.ts`, migrations `0046`/`0039`) |
| Web and mobile: workspace and host sections, install buttons, session list, approval card | Done (`WorkspaceExtensions.tsx`, `HostExtensions.tsx`, `session-panel.tsx`; mobile: the approval card) |
| Pi's built-ins from the host's configuration: code mode | Done (`extensions/builtin.ts`, `host-config.ts`, `HostExtensions.tsx`) |
| Pikibun's hook packages from npm at a pinned version (`--managed-extensions`) | Done, with no pins yet ([extension loading](extension-loading.md), phase 1) |

## Pikibun's built-in extensions (`piki:`)

The connector also carries workspace extensions of its own, `piki:gh`, `piki:glab` and `piki:azure-cli`, which every host
has without installing them and a workspace gets with its first repository on that forge: see
[Pikibun's built-in extensions](piki-extensions.md). Unlike Pi's built-ins above, the workspace chooses them, like any extension.

## Context files (`extensions/context-files`)

Pi adds a project's `AGENTS.md` or `CLAUDE.md` to its system prompt as its agent session starts. Pikibun's sessions
don't run that session, so they load neither. `@pikibun/pi-context-files` (`extensions/context-files/`, tests in
`tests/context-files.test.ts`) brings them back. It is a separate Pi package, also built into the connector as
`piki:context-files`, like the prompt audit, so a host installs nothing and every workspace has it, turned off, among
its default extensions (rule 11). Its `context-files` setting chooses the files: paths in each clone (alternatives
and wildcards), `host:` files from the host owner's context directory, and `https://` pages. Its `before_agent_start`
adds them as a prompt section, and its `tool_result` adds a clone's files to the result of the call that cloned it
during a message. It reads nothing that links outside its repository, into `.git`, or outside that context directory, and fetches no page from
a private network address. See its [README](../../extensions/context-files/README.md).

## A directory of a Git repository (#255)

A Git source may name a directory of its repository after the commit: `git:<url>@<commit>#<directory>`, for a package kept
in a monorepo. The URL can't hold a `#`, so the first one splits them. The directory is relative, in segments of
letters, digits and `._@-`, without `.` or `..`, and at most 200 characters (`gitSourcePath`). It is part of the package
key, so two directories of one repository are two extensions, and another commit of one is another version of it.

- **Installed with npm's `::path:`.** The connector installs `git+<url>.git#<commit>::path:<directory>`, with the
  flags a Git source always gets (`--ignore-scripts`, `npm_config_allow_git=root`). An npm older than 11.10.0 ignores
  `::path:` and installs the repository's root instead, so the connector asks npm its version first and refuses an older
  one (`GIT_PATH_NPM`). What npm installed must be a Pi extension package as the loader reads an installed one
  (`packageEntries` with a required manifest: a `pi.extensions` list or an `extensions/` directory, naming at least one
  module), or the install is undone.
- **Only to connectors that know the form** (`gitSubdirectories` in their capabilities). An older connector refuses a
  whole list with one source it can't parse, so the server leaves such sources out of its workspace answer and its
  required extensions, keeps its install and remove requests waiting (in the query, so they don't take the place of
  others it is sent), and refuses a new one with `connector_update_required`.
  It keeps running the workspace's other extensions.

## Later

- Decoupling extensions from connectors across Pikibun-server / remote, session-sandbox and host planes (auto-caching
  pinned `npm:` packages on sandboxed hosts, Pikibun-server extension metadata, Remote MCP servers and policy-gated
  model calls): planned in [extension-planes.md](extension-planes.md) (#438).
- Isolation in the session's sandbox on Windows, whose process container is started through a runner of its own: the rest of
  [extension-isolation.md](extension-isolation.md)'s step 3.
- Pikibun's own hook packages (`piki:pr-flow`, `piki:context-files`, `piki:prompt-audit`) installed by the store at a
  version the control plane pins, instead of compiled into the connector: planned in
  [extension-loading.md](extension-loading.md).
- `registerMcpServer` as tools; virtual models (`registerVirtualModel`) among the host's models, and provider code in a process of its own ([extension models](extension-models.md), "Left out").
- `ctx.ui.confirm`/`select` as cards; asking the session owner instead of refusing tools in Read-only messages.
