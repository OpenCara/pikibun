# Tools defined as data

> **From before the mesh.** This note describes Pikibun with a Pikibun server. [Pikibun as a mesh](mesh.md) replaces that server, and [what went with it](mesh.md#what-went-with-the-pikibun-server) says what of this is gone. What a host itself does, in its sandbox and with its sessions, is as described here unless a mesh note says otherwise.

> Approvals were removed: nothing in a session waits for a person's approval any more. A call runs, as [What a session may do](../approvals.md) describes, or is refused. What this document says about approval cards, permission requests and Auto-approve describes the design before that.

Status: implemented for `node`, `rust`, `go`, `dotnet`, `make` (program tools), `source_read`, `workspace` and `memory` (brokered; see [workspace-tool.md](workspace-tool.md) and [workspace-memory.md](workspace-memory.md)). `git`,
`python`, `browser`, the file tools, `schedule`, `sessions`, the `github_*` tools and the `gh`/`glab`/`az` command
extensions are still code in the connector.

## Why

Every tool a session has used to be code in the connector, so a new one (a `jvm` tool, a new document provider's read)
reached hosts only with a connector release, and only once each host updated. But most of what makes one of these
tools differ from another is not code:

- A **program tool** runs one program with its arguments as a list, in the session's sandbox, as one approved command.
  What differs is which programs, a fixed environment, where to look for them, and which commands to refuse (`npm
  publish`, `cargo login`). `rust`, `go`, `dotnet` and `make` were already four rows of one table.
- A **brokered tool** does its work on the control plane, as the session owner. On the host it only checks its
  arguments, asks for its permission, and forwards the call. `source_read` already read every kind of document
  through one route, so a new kind of source needed no connector update.

So the connector is now an engine for both kinds, and the control plane describes the tools as data:
`packages/shared/src/tool-definitions.ts`.

## Decisions

1. **Data, never code.** A definition is JSON the connector parses strictly (`parseToolDefinition`): fixed fields, every
   string a bounded word, nothing it runs. What a definition can't express stays a tool of the connector's own; adding a
   new kind of rule is a connector change, as it should be.

2. **Program tools.** A definition names its `programs`, a fixed `environment` (each value a plain word, written into the
   command unquoted, so the card shows exactly it), `path` (absolute directories looked in after PATH), an optional
   `toolchain` the connector provides (`node`: its own Node.js, first on PATH), `systemDefaults` (a variable set to a
   directory where the host has it, unless the session names one: rust's `RUSTUP_HOME`), whether the Windows sandbox
   offers it, and its share of the agent's instructions. Its call becomes a `program` operation exactly as before:
   `{ kind: "program", tool, command }`, decided as commands are.

3. **Refusals as a grammar.** Which commands a program tool refuses is a `ProgramGrammar` per program, which
   `refusedCommand` (`apps/runner/src/defined-tools.ts`) interprets: options that take a value, a leading `+toolchain`,
   whether `--` ends the command's words, launchers (`npx`, `corepack`), words passed over (`pnpm recursive`, `yarn npm`),
   words passed over with their value (`workspace <name>`), runners (`pnpm dlx`, `rustup run <toolchain>`), and refused
   word sequences, optionally with an argument pattern (`dotnet nuget add source --password`). Launched programs are
   followed only within the definition's own grammar, at most four deep. Every refusal of `node`, `rust` and `dotnet`
   before this change is reproduced: `node-command.ts` and `ecosystem-command.ts` now wrap the engine with the bundled
   definitions, so their tests check the interpreter.

4. **Brokered tools.** A definition names its `parameters` (string, integer or boolean, with a pattern, length, one-line
   or enum check and its refusal's words), its permission `target` (the parameters given, joined by `: `, as the control
   plane checks a one-call permission), its `route`, whether it writes, and its paragraph of the instructions, where
   `{sources}` stands for the workspace's document sources of kinds that are on. The call needs a write admission, as
   `source_read` did, and posts `{ sessionId, actorId, admissionId, callId, ...arguments }` to
   `/api/connectors/self/<route>` (or `/api/internal/<route>` without a connector). `source_read`'s route is the one it
   always had, `sources/read`, so a new connector with an old control plane works unchanged. Parameter names are lower
   case, so they never collide with the request's own fields.

5. **What may never be defined.** No definition takes the name of a tool that is code (`reservedToolNames`: the file
   tools, `git`, `python`, `browser`, the brokers, the retired shells), and the session drops one that does. No
   environment variable that changes what runs or how a shell starts (`PATH`, `LD_*`, `DYLD_*`, `BASH_ENV`,
   `NODE_OPTIONS`, `GIT_*` ...). No relative directory, no `..`, no route outside its place.

6. **Where definitions come from.** The control plane serves its definitions at `POST /api/connectors/self/tools`
   (`bundledToolDefinitions` of its release). A connector asks at most once a minute (`ToolDefinitionsSource`), keeps the
   last answer while it can't ask, and otherwise uses the ones it bundles: a control plane from before this change
   answers 404, and sessions get the tools they always had. A list keeps what it can parse, so a newer kind costs only
   its own tool; the connector logs each definition it passes over, with the parser's reason, once until that changes,
   so the host's owner can see why a tool is missing.

7. **When a session gets them.** A session builds its defined tools when it opens, into the same extension as its own
   tools, so a call the durable harness resumes finds its tool. Each write message asks again: a tool by a new name joins
   as one more installed extension at once; a changed definition of a tool the session has applies when it next opens.
   An extension's tool named like a defined one is left out, as for the session's own; but a new definition named like a
   tool one of the workspace's extensions this message runs with already offers is skipped, and a name a definition takes
   up is reserved against extensions from the next message on (`SessionExtensions.reserve`), as names present at open
   are, so a name never changes hands mid-session. The host's log notes both: a changed definition, and one an extension keeps the name of.

8. **Switches.** A definition names the Pikibun extensions that turn it on (`extensions`): it is offered while any of
   them is on (`source_read` has one per kind of document source). The connector decides each by `extensionSwitchOn`: as
   the catalogue says for an extension it knows, and for one only a newer control plane names, on unless the workspace
   lists it turned off. Such a connector asks for the workspace's extensions with `toolDefinitions: true`, and the
   control plane then sends it the switches of every extension its definitions name, though the connector doesn't report
   having them; its parser lets switches it doesn't know take no place among the workspace's 32.

9. **Names in operations and agents.** `ProgramOperation.tool` and a permission's `tool` may name a defined tool. The
   control plane accepts Pikibun's own and those it defines (`parseOperation`). The connector accepts its own program
   tools and those it has read from the control plane since it started (`knownDefinedProgramTool`); a session reads them
   as it opens, before any decision of its own comes back, and a restore reads them before it checks the backup's
   approvals. New sessions' agents list every defined tool too
   (`catalog.ts`), so their calls need no permission card; a connector that doesn't know one doesn't offer it.

10. **Document kinds on the control plane.** `source_read`'s per-kind switches (piki-extensions.md, note 35) are held
    where the read happens: the control plane refuses to read a source whose kind the workspace turned off
    (`source_kind_off`), before and after the read. Connectors from before the split, which offer `source_read` for every
    kind, are held to it too.

11. **A call's own timeout.** Every program tool, `git` and `python` take `timeout_seconds` (1 to the longest command
    time limit a host can have, 3600). It ends the call sooner than the host's command time limit, never later
    (`callLimits`), and leaves the host's other limits as they are, so a test run or server that may wait forever costs
    minutes, not the host's whole limit. It is part of the call, not of its operation: the operation, the card and what the
    control plane checks stay `{ kind: "program", tool, command }`, so a connector with it needs no newer control plane.

    A call without `timeout_seconds` that runs a test suite or a server (`longRun` in
    `apps/runner/src/program-defaults.ts`: `npm test`, `pnpm dev`, `node --test`, `pytest`, `cargo test`, `make test`
    and the like) gets 20 minutes, CI's own job limit, instead of the host's whole limit; its result's `hint` says so when
    it stops there. Agents were told to give one and forgot, and a hung suite then held a session for an hour. It is a
    guess from the command's words, so it only lowers a limit the call didn't name, and a call that names one keeps it.
    The parameter's description, from the connector, says it, not the shared definition's: a control plane's newer
    description would otherwise promise older connectors a default they don't have.

12. **A call's environment.** The program tools and `python` take `env`, variables set for the program as quoted
    assignments before it in the command, so the card shows them. A call can run any code in its sandbox already, so
    `env` grants nothing new; it only spares agents a `node -e` wrapper. `PATH` (the tool's own) and `LD_`/`DYLD_` ones
    are refused, and at most 16, each at most 4096 characters. Like the timeout, it is the connector's parameter: an
    older connector's open schema would take it and ignore it, so the shared description never names it.

13. **Where to run.** Agents left out `directory` and ran `pnpm test` at the worktree's top, which holds clones, not a
    project. A failed call there whose output says a `package.json`, `pyproject.toml`, `Cargo.toml`, `go.mod` or
    `Makefile` is missing, which the top lacks and a clone has, gets a `hint` naming the clones that have one. Nothing
    picks the directory for it: a call that meant the top (`npm init`) must still run there.

14. **A killed process.** A full `tsc --noEmit` on a host with little memory ends with exit 137, and the result said
    only `Sandbox process failed (exit 137)`, which reads like a failure of the code. A failed call whose result begins
    with exit 137 or SIGKILL (`killedHint`: the sandbox's `Sandbox process failed (exit 137)` or `(SIGKILL)`, a session
    on the host's `Command failed (exit 137)` or `Command killed by SIGKILL`) gets a `hint`: the process was killed,
    most likely for want of memory, so run a smaller part or rely on CI for the full run and say so. When the tool
    itself kills the process (its time limit, a stop, the output limit, the sandbox closing), the result begins with
    that reason instead of the exit status, so those never get the hint; the match is on the beginning only, so output
    that merely prints `exit 137` doesn't either. It says "most likely" because nothing tells the tool who sent the
    signal: the kernel's memory killer is the usual sender, but a process past its CPU-time limit (the helper's
    `RLIMIT_CPU`, which only a host with the shortest command time limit sets low) or one killed by another process
    ends the same way. Windows has no such exit status, so nothing matches there. The `git` tool doesn't give it:
    the advice (fewer files, CI) is about builds and test runs.

## Adding a tool

- A program tool or brokered tool the engine can express: add its definition to `bundledToolDefinitions`, its switch
  to the Pikibun extension catalogue (`piki-extensions.ts`, `sessionTools`), its description for people
  (`pikibunToolDescriptions`), and for a brokered tool its route on the control plane. Connectors of this release and
  later run it as soon as the control plane is deployed. `tests/defined-tools.test.ts` checks the catalogue agrees.
- Name it outside `toolNames`: older connectors ignore an agent tool they don't know.

## Later

- Bounded JSON Schema (`inputSchema`), `readOnlySafe` and Workspace Remote MCP tools as brokered definitions: planned in
  [extension-planes.md](extension-planes.md) (#438).
- `python` and `git` as definitions: python's `venv` parameter and `-m module` launching, and git's subcommand list and
  abbreviated, clustered options, need rule kinds of their own.
- `gh`, `glab` and `az` as program tools in the sandbox, with the proxy's credentials as a definition's field.
- A changed definition applying to an open session at its next message, not its next open.

## Where things are

| Part | Where |
|---|---|
| Types, parser, bundled definitions | `packages/shared/src/tool-definitions.ts` |
| The engine: grammar, requests, commands, brokered arguments | `apps/runner/src/defined-tools.ts` |
| Reading them on a connector | `apps/runner/src/tool-definitions-source.ts`; `connector.ts` (`toolDefinitions`, `brokered`) |
| Registering, switching and running them in a session | `apps/runner/src/session/definitions.ts` (`SessionDefinitions`: `fetch`, `load`, `refresh`); `session/tools/defined.ts` (`definedTool`); `session/availability.ts` (`definedToolsOff`, `sessionToolsOff`) |
| Serving them; names in operations and agents | `apps/server/src/connectors.ts`, `authority/operations.ts`, `catalog.ts`, `extensions.ts` |
| Tests | `tests/defined-tools.test.ts`, and in `node-command`, `ecosystem-command`, `runner-program-tools`, `connectors` |

## Why `git` and `python` are still code

Both are program tools in every other respect (one program, its arguments as a list, one approved command), but their
refusals need rules the grammar of decision 3 doesn't have. Adding those rules would be a connector change either way,
so until a third tool needs the same rule they stay hand-written, in one file each
(`apps/runner/src/git-command.ts`, `apps/runner/src/python-command.ts`):

- **`git` allows, the grammar refuses.** The grammar lists the word sequences a program refuses and runs everything
  else. `git` is the other way round: it runs only the subcommands in `gitSubcommands` and refuses Git's own options
  before the subcommand (`-C`, `-c`, `--git-dir`, `--exec-path`). An allow-list of first words is not a rule a
  definition can state.
- **`git` matches options as Git reads them.** The options that name a program or load settings (`--upload-pack`,
  `--exec`, `--template`, `--config`, `lfs merge-driver --program`) are refused in every spelling Git takes: any unambiguous abbreviation of the
  long form (`--upload-p`, `--e`), and the short form inside a cluster of short options, up to the first letter that
  takes a value (`-ix`, but not the `x` of `-bx`). The grammar compares whole words.
- **`python` follows modules and package specs.** `python3 -m twine upload` runs a module as a program, under any of
  the interpreter's names (`python`, `python3.12`), with `-mtwine` as one word too, and launchers name what they run
  as a package spec whose version is stripped first (`uvx twine==5`, `uv tool run twine@5`). The grammar follows
  launchers by plain program name only.
- **`python` takes a `venv`.** Its call names a virtual environment whose programs run instead of the host's, which
  changes the command the card shows. Program definitions have no parameter beyond `program`, `args` and `directory`.

As for the tools that are data, these lists are not the security boundary. They keep the plain forms of a refused
command off approval cards, so a card can be read at face value; a command that reaches the same effect another way (a
script, a repository's own Git configuration) is stopped by the approval of the card and by the sandbox, not by them.
