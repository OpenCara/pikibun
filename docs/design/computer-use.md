# Computer use: the desktop of a host its owner uses

A session on a host could run any program there, but couldn't use one that only has windows: a desktop app with no
command line, a settings dialog, an installer. `piki:computer` turns on the `computer` tool, with which the agent sees
and uses the apps on the desktop of the session's host. How to use it is in [the extensions page](../extensions.md#computer-use-pikicomputer).

## Decisions

1. **The person's own desktop first, never a sandbox's.** What was asked for is control of one's own Mac or PC. A
   sandbox has no desktop; [`serve.desktop`](session-apps.md) gives one app a virtual one, for one call. A lasting
   virtual desktop for sandboxed sessions is [later](#later).
2. **agent-desktop does the work.** [agent-desktop](https://github.com/vercel-labs/agent-desktop) (Apache-2.0) reads an
   app through the system's accessibility tree (AX on macOS, UI Automation on Windows, AT-SPI on Linux), names each
   element with a ref, acts on refs in the background, and says of each action whether it was confirmed and whether a
   retry is safe. The model gets text rather than a picture for most steps, and any model can use it. Compared with it:
   Cua Driver works as well but sends telemetry unless told not to and offers some 65 tools; the Pi extensions for
   computer use wrap one of the two, and outside the sandbox no one can answer their confirmations here; a provider's
   own computer tool (Anthropic's `computer_toolset_20260801`) isn't in Pi 1.12.0, and works by coordinates.
3. **One tool, agent-desktop's commands.** `computer {command, args}` takes a command's arguments as a list, as `gh`
   and `git` do, so its own `--help` and error messages hold and a newer version's options work at once. The commands
   are a fixed list (`packages/shared/src/computer.ts`): those that look at and act on apps and windows. Left out are
   the ones that serve or script others (`mcp`, `batch`, `sandbox`), keep state (`session`, `trace`,
   `cursor-overlay`), hold a key or button down, and read the clipboard or the notifications, which hold what the
   person copied and was sent. The options that write files (`--trace`, `--debug`, `--screenshot`, a screenshot's path)
   or read standard input are refused, and `--headed` is the tool's own `headed`, so the record shows it. Refused
   too are the options with which a command it takes reads the notifications: `wait --notification`, and any `--surface`
   but those of a window and its app (so not `notification-center`, `action-center` or the system's others).
4. **It gives no new authority, and is narrower than what a session on the host has.** Such a session already runs any
   program as the host's owner, agent-desktop included. The tool still answers only the host's owner's own words, in
   their own session: a member granted host commands may run commands there, but the desktop has the owner's accounts
   signed in and the owner sitting at it. It is refused in **Read only**, looking included, since a window's content is
   the owner's, not the session's. A role's tool group can leave it out, and members' and viewers' do.
   Their own words are a message they sent themselves, and the run of a session's schedule whose prompt they wrote, by
   the one rule their own MCP servers and the `workspace` tool follow ([whose words](mesh-connections.md)), which the
   runner asks the host for each call, with the run's own mark (`ToolCalls.ownWords`, `#ownWords`; #928, #941).
   A message another session's agent sent, the one it opened a session with, a workspace's schedule and a schedule an agent wrote on such a message are run as
   the owner too, but an agent wrote them, perhaps from a page it read in a sandbox, so they are refused, looking
   included. A schedule the owner wrote may use the desktop with nobody near to stop it, as they chose its words (the
   owner's decision of 2026-12-31). Its time isn't held to that: as for their own MCP servers, an agent working on
   another session's message may change when it runs, or turn a paused one on, and it keeps its mark. A message the
   owner sends while a relayed one is at work can join that run, and is refused with it: the refusal says to ask again
   once that work is done. Where there is no host to ask, a run that wasn't attended is refused.
5. **Two switches, both off.** The workspace adds `piki:computer` (opt-in, as the tunnel is), and the host's owner
   installs agent-desktop there; on macOS they also allow it under Privacy & Security. Nothing is downloaded, and no
   host setting is added: a host without agent-desktop has no computer tool, and the session says why.
6. **Finding agent-desktop.** npm's package has the programs of every platform behind a Node.js launcher. The connector
   runs the platform's own program beside that launcher, so a stop ends it and no Node.js starts for each call. It looks
   on `PATH`, beside the connector's Node.js and in the usual folders, since a connector the app starts has a short
   `PATH`; `PIKIBUN_AGENT_DESKTOP` names another. In WSL it prefers the package's Windows program, which Windows runs in
   the person's own session: their desktop is Windows', not WSLg's.
7. **A call is a process that ends.** It runs in the session's worktree with the connector's environment less what is
   the connector's own (`CONNECTOR_ENVIRONMENT`, and the names the host keeps private), since an app that `launch`
   starts inherits it. Stop, or the time limit, kills agent-desktop and not the apps it opened, and the answer says that
   what was done stays done.
8. **What stays on the computer.** agent-desktop keeps its latest snapshots' refs, with the names and values it read, in
   `~/.agent-desktop`, which only its user reads. The tool leaves it there: an ACL that other programs widen makes
   agent-desktop refuse a folder, and the default is the one it looks after.
9. **What people see.** Each call is a record in the transcript with its command and arguments, so text it types is
   there for everyone who may read the session, and its screenshots are in the conversation. The agent is told never
   to type a password or a code, to treat what a window shows as information, and to ask before it sends, buys,
   publishes or deletes. Those are instructions, not a boundary: a page or a message on the screen can still mislead a
   model ([the rationale](security-rationale.md#computer-use)).

10. **An action answers with the window after it.** Each command that acts on a window's content is followed by a snapshot
    of that window, 0.3 seconds later, given as `after` with new refs: checking costs no call of its own, and isn't
    skipped. The window is the one the call names, the one its ref was read from (the tool keeps the windows of its last
    64 snapshots), or the one agent-desktop's answer names; `--app` is used where only that is known. A window that
    closed, or one of more than 24,000 characters, is said to be unseen, with how to look. It costs about 0.6 seconds,
    and `look: false` leaves it out for quick steps in a row. Moving and resizing windows has none.
11. **One session at a time acts on the desktop.** Two agents clicking in the same apps undo each other. The first
    acting call of a message takes the desktop for its session, until that message ends or it hasn't acted for ten
    minutes; another session's action is refused meanwhile, naming the session that has it only where both are in one
    workspace: a refusal is read by its workspace's members, whom a personal session's title is none of the business of.
    Looking is never refused.
    The turn is kept in the connector's memory, so it doesn't hold between two hosts on one computer (one in WSL and one
    in Windows, say), nor against the person, whose own clicks come first.
12. **Done means seen.** The agent is told to say something is done only when it saw it on the screen after its last
    action, to say what it saw, and to say what it couldn't confirm. It is an instruction: nothing checks the claim.
    Decisions 10 to 12 follow [NVIDIA's NOCA](https://github.com/NVIDIA/NOCA), which returns a new observation with each
    action, gives a machine one task at a time and ends a task only on cited evidence, in code. NOCA itself is a whole
    agent with a sandbox and servers of its own, so it isn't what drives the desktop here.

## Checked

- `tests/computer-use.test.ts`, with a stand-in for agent-desktop: the commands and options taken and refused, how the
  program is found, stopping, the environment, the look after an action, whose turn the desktop is, and a session's calls: off until added, the host's owner alone, Read
  only, a run nobody attends, a host without it, and a screenshot reaching the model.
- `tests/mesh-mcp.test.ts`, on a real host: the desktop used for the owner's message and for a schedule they wrote,
  and refused for a schedule made while working on another session's message; and the host telling the owner's message
  from another session's and from the one a session was opened with.
- By hand, with agent-desktop 1.4.1, in the background (`headed` false), each time on a small window made for it:
  listing windows, reading its elements, typing in its field, pressing its button and taking its screenshot.
  - On a WSL2 host, through a session's own `computer` tool, a scripted model choosing the calls: Windows' desktop, 0.3
    to 0.7 seconds a call.
  - On macOS 27.3 (arm64) and Windows 11 (x64), through `computerDriver` and `runComputer` alone, in sessions on those
    hosts: 0.04 to 0.8 seconds a call, but for the first read of a window on the Mac, 2.2 seconds. On the Mac,
    Pikibun.app started the connector, and Accessibility and Screen Recording were allowed already.
  - On that WSL2 host again, through a session's tool, the look after an action: the typed text and the changed title
    were in `after`, its refs were used for the next action, and a button that closed its window said so.
  - A click is often `delivered_unverified` though it worked: the tool's description says to see in `after`, not to repeat it.
- Not checked: `headed` calls, a permission that is denied, a Linux desktop, apps run as an administrator, a locked
  screen, and a real model at work.

## Later

- **A lasting virtual desktop in the sandbox**, for work that shouldn't touch the person's own. agent-desktop 1.4.1
  worked in the Linux sandbox on `Xvnc` with a window manager, a D-Bus session and AT-SPI, once `/tmp` was a directory:
  it refuses the sandbox's link there.
- **A sign on the desktop that an agent is at work**, with a stop there. agent-desktop can draw a cursor of its own, in
  a session of its own.
