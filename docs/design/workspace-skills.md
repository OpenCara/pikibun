# Workspace skills (proposed)

Skills reach a session from two places today ([skills](skills.md)): the repositories cloned into its worktree
(`.pi/skills`, `.agents/skills`, `.claude/skills`, listed for the model where `piki:skills` is on), and the workspace's
extensions (`pi.skills` or `resources_discover`, copied to `.pikibun/skills/<extension>/` and listed whenever the
extension is on). This note proposes a third: skills that belong to the workspace itself, which its owners and admins
manage as they manage remote MCP servers, with no package and no host install. Nothing here is built yet.

## Why

- **No home for a workspace's own procedures.** Release steps, review conventions or "how we deploy" apply across
  every repository of a workspace, and a workspace with no repository has none to put them in. Today such a skill
  must be copied into each repository, or wrapped in a Pi package as an extension: a `git:` or `npm:` source, an
  integrity lock, and, on an unsandboxed host or for a session on the host, an install by the host's owner
  ([extension planes](extension-planes.md), Plane 3). That is a package's machinery for a Markdown file.
- **Remote MCP servers come without their manual.** A workspace that adds a remote MCP server (an image or video
  generator, a tracker) often wants to tell the agent how its team uses it: which tool for which job, what to check
  before spending credits. That text belongs next to the server's registration and should come and go with it.
- **The repositories' trust doesn't fit.** A repository's skill is written by anyone who can push, which is why
  `piki:skills` is a switch of its own. A skill only owners and admins can write has an extension's trust instead, and
  can be listed as an extension's skills are.
- **A skill is data, not code.** Nothing runs to provide it, so it fits Plane 1 of [extension planes](extension-planes.md)
  (configured once in the workspace, served by the Pikibun server, on every host at once), not Planes 2 and 3.

## Decisions

1. **An authority table, as remote MCP servers have.** `workspace_skills` (`apps/server/src/authority/workspace-skills/`),
   at most 32 per workspace, managed by owners and admins at `/api/workspaces/:id/skills` and under **Settings →
   Workspaces →** the workspace **→ Extensions → Skills**. A row holds:
   - `name`: a command name (`session-commands.ts`' rules, as an extension skill's), unique in the workspace;
   - `description`: required, at most 1,024 characters (Pi's limit, which the prompt applies anyway);
   - `enabled`, and `disableModelInvocation` (answers to `/skill:<name>` only, as the front matter key does);
   - `source`: one of
     - `{ kind: "text", files }`: `SKILL.md`'s body and up to 49 further text files, edited on the page;
     - `{ kind: "repository", repository, path, commit }`: a folder in one of the workspace's repositories at a pinned
       commit, which the Pikibun server reads through the forge with the workspace's access when the row is saved
       and when someone presses **Update** (which moves the pin to the branch's head, as a person's decision).
   - optionally `mcpServer`: the id of a remote MCP server; the skill is then served only while that server is
     enabled and shared, and the server's page lists it.

   Bounds are an extension skill's, checked on save and again in the session (`planSkills`): file paths that stay in
   the folder and don't start with a dot, text only, 256 KB a file, 1 MB a skill, 50 files.

2. **Why a pinned repository source, not only text.** Text kept in a database loses what a repository gives a skill:
   history, review in a pull request, and changing with the code it describes. A pinned commit keeps those, and keeps
   the trust of a row only an owner or admin moves: the text listed is the text at the commit a person chose, not
   whatever the branch says now. The repository's own `.pi/skills` stay as they are, under `piki:skills`.

3. **Delivered with the workspace's extensions.** A connector that announces `workspaceSkills` in its capabilities
   asks with `workspaceSkills: true` on `/api/connectors/self/extensions/workspace` and gets
   `WorkspaceExtensionsAnswer.skills`: the enabled rows' names, descriptions and files, bounded as above. Older
   connectors don't ask and get none. The switch is `piki:workspace-skills`, on unless a workspace turns it off, as
   `piki:remote-mcp` is.

4. **Copied and listed as an extension's skills are.** The session treats the answer as one more `ProvidedSkills`
   beside the extensions', with `piki:workspace-skills` as its source: before each message that may act,
   `ExtensionSkillFiles` copies each skill to `.pikibun/skills/workspace-skills/<name>/` (the folder `extensionOwner`
   names for that source; `planSkills` already suffixes a folder two sources would share, so nothing is reserved and
   `piki:workspace`'s own folder stays `workspace`), reads every copy back and rewrites one that differs, and the prompt and
   `/skill:<name>` use the host's memory of the answer, never the copy ([skills, phase 2](skills.md#phase-2-skills-that-extensions-ship-as-built)).
   Views, side asks and Read-only messages write nothing and use what the last acting message received. The skills
   are listed whatever `piki:skills` says, since owners and admins wrote them. The prompt's note on
   `.pikibun/skills` (`skills.ts`) then says those skills come with the workspace's extensions or its own settings.

5. **Names.** A workspace skill's name is unique among the workspace's rows. Where a repository or an extension skill
   claims the same name, `qualifiedNames` qualifies them as it does two clones' skills today, so none is dropped and
   none silently wins. The settings page warns when a row's name is also an extension skill's.

6. **The workspace tool reads them and changes none.** A workspace skill's text reaches every session's system
   prompt and is followed when loaded, as surely as a remote context page does, so creating, editing, enabling or
   re-pinning one is a person's decision, as [workspace tool](workspace-tool.md) decision 13 makes a new context URL.
   The tool may list them and turn one off (which narrows what the agent is told); anything else is refused with
   `403 workspace_skill_by_person` and the page's path, so the agent tells the person rather than look for another
   way.

7. **What stays with extensions.** A skill whose text depends on the workspace's settings, or that ships beside tools
   or hooks (`pull-request-flow`, `sub-agents`), stays an extension's: a workspace skill is fixed text.

## Security

- **Who writes it.** Only owners and admins, through the app or the API; the agent can't (decision 6). A
  repository-sourced skill is the text at a commit an owner or admin pinned, so a later push to that repository
  changes nothing until someone presses **Update**.
- **What it can do.** Nothing more than the session may already do: it is text in the prompt, and the list says a
  skill widens nothing ([security rationale](security-rationale.md)). It reaches every session of the workspace,
  including members' and Read-only ones' prompts, so the page says not to put secrets in a skill, as for extensions.
- **The copies.** The same check as extension skills: the host lists its own text, restores a changed copy before
  each acting message, and the gap between that check and the agent's `read` is the one [skills](skills.md) describes.
- **Repository reads.** The Pikibun server reads only the workspace's repositories, with the workspace's access, at
  a commit, bounded as above; it follows no link out of the folder.

## Costs

- **Prompt space.** Every enabled skill's name and description is in every session's list. The existing caps hold
  (100 skills and 20,000 characters for the whole list, shared with the repositories' and extensions' skills), and a
  workspace can disable a row or mark it `disableModelInvocation` rather than delete it.
- **One more provider per message.** The answer comes with the workspace's extensions, which the connector already
  asks for, and the copy check adds one read per copied file, as it does for extension skills.

## Phases

| Phase | What | Needs a new connector |
|---|---|---|
| 1 | Table, API and settings page with `text` sources; delivery, copy and listing; workspace tool reads and turns off | Yes |
| 2 | `repository` sources pinned to a commit, with **Update** | No (server only) |
| 3 | `mcpServer` links: a skill served with its remote MCP server, shown on its page | No (server only) |

## Open questions

- **Scoping.** Should a row be limited to some tool groups (members, admins) or some hosts? Not in phase 1: a skill
  widens nothing, and scoping can be added to the row later without changing how it is delivered.
- **Precedence instead of qualification.** Should a workspace skill replace a repository skill of the same name, as a
  team's override? Qualifying keeps both and is what the session does today; a replacement rule can come later if
  workspaces ask for it.
- **Shared across workspaces.** An organisation with several workspaces may want one library. That is a question for
  extensions too, and is left to whatever answers it there.
