# Workspace memory kept in a repository

Status: built. User docs: [Extensions → Workspace memory](../extensions.md#workspace-memory-pikimemory).

A workspace's memory (its instructions and what its sessions learned, [the design](workspace-memory.md)) is kept in
the workspace's database, which one host keeps ([phase 3 of the mesh](mesh-brought-back.md#phase-3-a-workspaces-database-with-its-memory-in-it)).
This note lets a workspace keep it in one of its Git repositories instead: two Markdown files on a branch, which
every session's host reads.

## Why

- **No host has to keep it.** A workspace's database needs a member to offer a host and an owner or admin to choose
  it. Until then there is no memory, and while that host is off, nothing changes it and a host that never read it
  has none. A repository is reached from every host that reaches the workspace's repositories.
- **What a repository gives a text.** History, a diff of each change, review in a pull request, and blame: the
  [workspace skills](workspace-skills.md) note gave the same reasons for skills read from a repository. The database
  keeps one revision and no history ([Left out](workspace-memory.md#left-out-for-now)).
- **It changes with the code it describes.** A memory that says where things live can be changed in the pull
  request that moves them.

## Decisions

1. **A setting of the workspace, `sessions.memory-store`.** `{ "repository": <the id of one of the workspace's
   repositories>, "branch"?: <a branch or tag>, "folder"?: <a folder> }`, written by owners and admins as the other
   settings for its sessions are ([`sessionSettingChange`](../../packages/shared/src/mesh-workspace.ts)), read and
   written by the app at `/api/workspaces/:workspace/memory-store`. Without it, or with `repository: null`, the
   memory is the database's, as before. The branch defaults to the repository's own (`ref`, where the workspace set
   one) and then to its default branch; the folder to `.pikibun`. A setting that names a repository the workspace
   no longer has keeps no memory at all, rather than fall back to the database's, which would put a different text
   in every prompt without anyone choosing it.

2. **Two files.** `<folder>/instructions.md` and `<folder>/memory.md`, each optional (a missing one is empty), held
   to the database's limits (16,000 and 32,000 characters). A longer file is cut there, and the cut says so in the
   text, so the agent and whoever reads the prompt know to shorten it. A file of more than 1 MB, a link or a folder
   at either path is read as empty.

3. **Read by each session's host, as the database is asked.** A host reads the memory for its sessions with each
   message, and keeps what it read for 30 seconds, as it keeps the database's answer
   (`#memoryAnswer` in `apps/runner/src/mesh/sessions.ts`). It asks the forge for the branch's commit
   (`git ls-remote`) and reads the files again only when the commit moved: a shallow, blob-less fetch of that one
   commit into a temporary repository, then the two blobs (`apps/runner/src/mesh/repository-memory.ts`). A name
   is a branch first, and a tag only where no branch has it, so a tag named like the branch can't stand in for it;
   the fetch names that full ref (`refs/heads/<branch>`), and what was read is held under the commit fetched. The token
   reaches Git as a header in its environment, as the host's other reads of a repository do
   ([`remote-refs.ts`](../../apps/runner/src/mesh/remote-refs.ts)), and never a file. While a read fails, sessions use
   what their host read last and the host reports the failure, as with a database that is off (but for another
   member's sessions with nothing lent to read with: decision 4).

4. **Whose access reads it: the one that serves the session's owner, as their clone would.** A host holds two
   answers for a workspace, keyed by the workspace and by whose sessions they are for (`#memoryKey`):
   - for its person's own sessions, read with their credential for that repository (one they keep, or the host's
     own Git credentials where they turned those on), or with none where they have none, which reads a public
     repository;
   - for the other members' sessions it runs, read only with a credential its person lent the workspace, or with
     none, as anyone reads. It is read only on a host shared with the workspace, since no other host runs them.

   That is the rule of [credentials](mesh-credentials.md#who-it-serves) (`#credentialFor`), which the memory tool's
   `read` follows too, so a session's prompt and its tool agree. Both answers cross to the session in the
   workspace's answer (`WorkspaceExtensionsAnswer`), as `memory` and `membersMemory`; a session takes `memory` where
   its owner is its host's person (`connectorOwnerId`) and `membersMemory` otherwise, so what the person's unlent
   token read never reaches another member's prompt. Where nothing lent reads a private repository, another
   member's session gets no memory, and the host reports no failure: nothing is wrong with it. The database's memory
   is the same for both. Why not one answer for every session: the one who names the repository (an owner or
   admin) and the one whose access reads it (the host's person) are different people, and a person who shares a host
   agreed to run sessions that read as anyone reads
   ([#735](https://github.com/OpenCara/pikibun/issues/735)). **Not built**: a host with no credential for a
   private repository asking another member's host to read it (the call through another host that
   [credentials](mesh-credentials.md#a-call-through-another-host) describes for Git). Such a host's sessions get no
   memory, and for its person's own sessions the failure says why.

5. **Changed by pull request; the memory tool only reads.** In the database, agents propose notes and owners and
   admins keep them (decision 2 of [the design](workspace-memory.md#decisions)). In a repository, a pull request is
   the proposal and its merge the keeping: who may merge to that branch is who keeps the memory, which the forge's
   branch protection decides. So `memory {action: "note" | "update" | "resolve" | "notes"}` are refused there, with
   where the files are and that a change is a pull request; `read` answers the files' text with the commit it read.
   The instructions every session gets say the same, and tell the agent to leave the merge of such a pull request to
   the people who review that repository. The workspace's database, where it has one, keeps its notes and texts
   untouched, for whenever the workspace goes back to it.

6. **The settings page.** **Agents → Workspace memory** gets **Kept in**: the workspace's database or one of its
   repositories, with the branch and the folder, which owners and admins change. While a repository keeps it, the page
   says where and hides the editor and the proposed notes: the app holds no Git and no credential to read the files
   with, so it points at them rather than show a copy that may be stale.

7. **The prompt.** The text names the repository, the branch, the files and the commit read, instead of a revision,
   and the agent is still told to trust the files where they disagree with the memory. `WorkspaceMemoryPrompt` gets
   `repository` (`name`, `ref`, `folder`, `commit`), which a session parses as it parses the rest.

## Security

- **Who writes what every prompt holds.** In the database, owners and admins. In a repository, whoever may push to
  that branch: a workspace that keeps its memory there should protect the branch (required reviews), as it would for
  `AGENTS.md`, which [context files](../extensions.md#context-files-pikicontext-files) already put in every prompt from the repositories. Choosing the
  repository is an owner's or admin's decision, in the workspace's log.
- **A prompt-injected agent** can open a pull request that edits the memory, as it can for any file. It can't merge
  it through the memory tool, and its instructions tell it not to; branch protection is what holds where it may merge.
- **The token** stays on the host: in the environment of the `git` it runs, never in a file, the temporary
  repository is removed after each read, and an error the forge sends back has any `Authorization` text taken out.

## What was checked

- `tests/repository-memory.test.ts`, against a repository served over `file://`: the two files at the branch's
  commit, a branch and a tag named, a branch read rather than a tag of its name, the repository's top, missing files, a file cut at its limit, a link, a folder
  and a file over a megabyte read as empty, an unchanged commit not fetched again and a moved one fetched; the
  prompt's text and its parsing; and a host that gives its sessions the files once the workspace names the
  repository, answers the memory tool's `read` with them, refuses the other actions, and has no memory once the
  repository is no longer the workspace's. A host whose person keeps a credential that reads the repository: its
  person's sessions get the files; another member's session on it, once it is shared, gets none, and its memory
  tool fails as anyone's read does, with no failure reported; lent to the workspace, the credential reads for both,
  the prompt and the tool; withdrawn, it reads for the other members no more.
- `tests/runner-session-parts.test.ts`: a session takes `memory` where its owner is its host's person, and
  `membersMemory` otherwise, including where the host's person isn't known.
- `tests/mesh-sessions.test.ts`: the setting's default, what it refuses and what it reads back.
- `apps/nsh/tests/settings.test.tsx`: choosing a repository, a branch and a folder, a folder refused, and going
  back to the database; the page showing where the files are instead of the editor and the notes.
- **Not run**: a read from a real forge with a token. The token reaches `git` as `remote-refs.ts` gives it, which
  is how the host already checks a session's starting branch.

## Not built

- Showing the files' text on the settings page, and editing them there through a pull request.
- Reading through another member's host (decision 4).
- Notes kept in the database while the texts are in a repository, or notes opened as pull requests by the host.
