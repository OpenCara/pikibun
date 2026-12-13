# Skills and plugins a workspace is offered, and files beside the log

Status: built on the cut-over branch, as part of step 6 of [the mesh](mesh.md) (decision 7). Every choice here that
changes what people may do or what others can read is marked **Proposed**: it is built that way, and it is the
owner's to confirm.

Decision 7 says skills, extensions and plugins are offered to a workspace the same way, and that they are data, text
or a package pinned to a digest, which travels beside the log. [Extensions](mesh-extensions.md) were built first, as
offers that name a package on npm or in a Git repository, which each host fetches from there. This note is the other
two, and the first thing that goes from host to host beside a log rather than in one.

## What is offered

- **A skill** is a folder with a `SKILL.md`, which starts with its name and its description between two lines of
  `---`, and whatever other text files it needs ([Agent Skills](https://agentskills.io)' format, which the runner
  already reads from a repository and from an extension's package).
- **A plugin** is a folder of several skills, each at `skills/<name>/SKILL.md`. That is the part of a Claude Code
  plugin or a Pi package that is data. Nothing else in such a folder is taken: no command, agent, hook or MCP
  server, and no code. Code reaches a session as [an extension](mesh-extensions.md), which a host runs in its own
  process, or as [a remote MCP server](mesh-connections.md), which a host calls.

Both are **a bundle**: the files' paths and texts, sorted by path, as one JSON text
(`packages/shared/src/mesh-bundles.ts`). Its SHA-256 is its digest. A path is relative, with no part that starts
with a dot, so a bundle can't hold `.git`, `.env` or a way out of its folder; a file is text of at most 256 KB, and
a bundle holds at most 100 files and 700 KB, which is what one request between two peers carries.

The offer is an operation in the workspace's log, as every offer is ([offers](mesh-offers.md)). It is named
`skill.<name>-<hash>` or `plugin.<name>-<hash>`, and says the kind, the name, a description cut to 200 characters,
the digest, the size, and the name and description of each skill inside. The files are not in the log: a log is
kept for good by every member's host and every member's app, and a skill's text is neither small nor needed by a
phone.

Any member offers, and an owner or admin accepts, disables or disallows, as for the other kinds. An owner's or
admin's own offer is accepted with it. A workspace is offered at most 80 skills and plugins.

## Where the files are

A host keeps a bundle in `mesh/bundles/<digest>.json`, a file only its user reads. The host that an offer was made
on keeps it first. An app keeps none: it sends the files to one of its person's hosts (the request `own`, action
`bundle-put`), which answers with what to sign, and then signs the offer itself.

A host that keeps a workspace's log and lacks a bundle one of its accepted offers names asks for it: the hosts of
the offering member first, then the other members' hosts, twelve at most. The request is `bundle`, with the asking
person, the workspace and the digest. A host answers when:

1. the asking device is one its copy of that person's log lists, proven if it is a browser's;
2. that person has a role in the workspace, by the host's copy of its log;
3. an offer in that log names the digest, was made by someone who is still a member, and isn't disallowed;
4. the host keeps the files.

So a member reads a skill before it is accepted, as they read the offer, and nobody reads a disallowed one from a
host that has heard of the refusal. The asker checks the digest of what it was sent and keeps nothing that differs.
A host that found the files on none of its peers tries again a minute later.

## What a session gets

A host gives a session its workspace's accepted skills with the rest of what the workspace sets for its sessions
(`MeshSessions.workspace`), and the runner writes them into the session's worktree beside the skills of the
workspace's extensions, where the agent reads them as files:

- a skill at `.pikibun/skills/workspace/<name>/`;
- a plugin's skills at `.pikibun/skills/<plugin>/<name>/`.

The runner lists each to the model by its name and description, unless its `SKILL.md` says
`disable-model-invocation: true`, and copies the files again when one was changed or deleted, as it does for an
extension's skills. Where two accepted offers have one name, the one signed first is used. A skill disabled or
disallowed, or one whose member left, is gone from a session the next time its host reads the workspace's settings,
within a minute.

A session started before a host had fetched the files gets them once the host has: a host waits a second and a
half for its peers, and no longer.

## From the command line and the app

```
pikibun mesh skills WORKSPACE            what was offered, and what was answered
pikibun mesh skill WORKSPACE FOLDER      offer a folder as a skill
pikibun mesh plugin WORKSPACE FOLDER     offer a folder of skills as a plugin (--name names it)
pikibun mesh skill WORKSPACE NAME --withdraw
pikibun mesh accept|disable|disallow WORKSPACE NAME
```

The command reads the folder as the bundle would hold it: text files, none whose name starts with a dot, and
nothing under `node_modules`.

The app's door answers `GET` and `POST /api/workspaces/:workspace/skills` and
`DELETE /api/workspaces/:workspace/skills/:offer`, and an offer is answered as any other is
(`PUT /api/workspaces/:workspace/offers/:offer`). **The app has no screen for them**: they are offered and answered
from the command line.

## A person's own library

A person also keeps skills and plugins of their own, for their own sessions in every workspace, without offering
them to any workspace. They are the same bundles, kept by the same hosts in `mesh/bundles/`. What names them is a
record of the person's (`apps/runner/src/mesh/library.ts`): the bundle's kind, name, description, digest, size and
skills, as an offer says them, with an ID of its own and when it was added. Records are kept with
[the personal records](personal-records.md) (`mesh/library/`, sealed where the host seals its secrets), at most 80.

- **Adding** one whose kind and name (in any case) the library already holds replaces it: the old record is removed
  and a new one, with a new ID, takes its place. A removal is remembered for 90 days, so a host that still had the
  old record doesn't bring it back, and an ID never comes back, so the tombstone of one removed can't remove one
  added again.
- **Between the person's hosts**, all of them, trusted with their tokens or not, as the files are no secret: a host
  passes its records and its removals to each of its person's other hosts (the own request `library-sync`) when
  they change, and again with the preferences, at most every five minutes as its logs change; of two of a name it
  keeps the one added last. A host fetches the
  files a record names from the person's other hosts, the one it was added on first (`library-bundle`, by digest),
  as soon as it has the record, and answers only for a digest its own copy of the library names. A browser asks for
  none of these.
- **To sessions**: a host adds its library to its answer about a workspace (`ownerSkills`), and its runner writes it
  into the worktrees of its own person's sessions only, after the workspace's skills: a skill at
  `.pikibun/skills/personal/<name>/` (twenty skills a folder, so the twenty-first goes in `personal-2/`, and so on),
  a plugin's skills at `.pikibun/skills/<plugin>/<name>/`. A host that lacks some files fetches them all at once
  before it answers. Another member's
  session on that host never gets it, and the person's session on another member's host runs without it. It is
  listed to the model as any other skill. A change reaches a running session within the half minute its runner
  keeps that answer.
- **From the command line and the app**: `pikibun mesh library`, `library add FOLDER` (`--plugin`, `--name`) and
  `library remove NAME`; the door's `GET`, `POST` and `DELETE /api/me/library`; and Settings › Profile › Your
  skills, which lists them, removes one once confirmed, and adds a skill from a pasted `SKILL.md`. A skill of several
  files and a plugin are added from a folder on a host.

**Proposed**: the library goes to every host of the person, as preferences do, rather than only those trusted with
their tokens; and it reaches only the person's own sessions, so offering one to a workspace stays an offer, which
its owners and admins answer.

## Proposed

- **Any member reads an offered skill's files**, accepted or not, from any host that keeps them. The other reading
  is that only an owner or admin does until they accept. A member can't judge an offer they can't read, and the
  offer's own description is already in the log for all of them.
- **A plugin is its skills and nothing else.** Commands, agents and hooks of a Claude Code plugin are left out, and
  so is a Pi package's code. That keeps a plugin something a host only copies, never runs.
- **The files are not deleted from a host** when an offer is withdrawn or disallowed: the host stops giving them,
  and the file stays until someone removes it. A host can't tell whether another workspace's offer names the same
  digest tomorrow.
- **A skill's description in the log is public to the workspace's members and their hosts**, as every offer is.

## What was checked

`tests/mesh-bundles.test.ts`, on Linux:

- A bundle's text and digest, whatever order its files were given in; the paths and sizes it refuses; a folder read
  as one, without its dot files and binary files.
- A skill's header, plain, quoted and folded; a plugin's skills from its `skills` folder.
- The offer's value, strictly parsed, and which offers a workspace has: accepted ones of people who are still
  members, one for each name.
- Three hosts on one computer: a member offers a skill, the owner's host has no files until the owner accepts, then
  fetches them and gives them to sessions; a third host fetches them too; a host gives them to another member's
  host, to no device it doesn't know, to nobody outside the workspace, and to nobody once the offer is disallowed.
- `pikibun mesh skill`, `plugin`, `skills`, `disable` and `--withdraw`.
- A session on a host, started by another member: it reads a skill's file and a plugin's skill's file from its
  worktree, with the deterministic test provider.

The library: `tests/mesh-library.test.ts` keeps one item of a kind and a name, the latest, on a host and through a
merge, keeps a removed one removed and one added again apart from it, and parses a host's library strictly; on
three hosts on one computer, a person's library goes from one of their hosts to the other, the other fetches its
files and gives them in its answer for its own sessions and not as the workspace's, another person's host never has
it, a removal and a skill added again travel back, and a host gives no files its library no longer names;
`pikibun mesh library` adds a folder without its dot files, lists and removes it, and the door adds a pasted
`SKILL.md`, refuses one without a header and a plugin without a name, and removes one.
`tests/runner-session-parts.test.ts` gives the library to the host person's own session only, after the
workspace's skills; `tests/settings.test.tsx` adds, lists and removes from Profile; `tests/mesh-browser.test.ts`
refuses a browser every `library` action.

## Not built, not checked

- **The app's screen** for skills and plugins a workspace is offered.
- **A real session reading a skill of the library**: the checks stop at the host's answer and the runner's choice;
  writing them into the worktree is the code that writes the workspace's.
- **Removing a library's files from a host** once nothing names them.
- **A package of an extension travelling beside the log.** An extension is still fetched from npm or its Git host
  by each host. The bundle is text files; a tarball would need its own bound and its own check against the digest
  npm publishes.
- **Removing files nothing names any more.**
- **A real model using an offered skill.** The checks are that the files and the listing reach the session.
- **Windows and macOS**: the session check is skipped on Windows, as every check that starts a session is.
- **A host fetching from a peer across a relay**: every run was on one computer.
