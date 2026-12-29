# The sidebar, the main toolbar and Settings

> **From before the mesh.** This note describes Pikibun with a Pikibun server. [Pikibun as a mesh](mesh.md) replaces that server, and [what went with it](mesh.md#what-went-with-the-pikibun-server) says what of this is gone. What a host itself does, in its sandbox and with its sessions, is as described here unless a mesh note says otherwise.

On wider windows the app is a sidebar beside a main pane. The sidebar used to open with four rows before any
session: **New session**, **Sessions**, **Open by ID** and **Commands**. They pushed the list down, and three of them
were ways to reach things the command palette already reaches. This note says where they went and why, and how
Settings changed alongside, after two apps of the same kind: [Paseo](https://github.com/getpaseo/paseo) and
[Orca](https://github.com/stablyai/orca).

> **Being replaced.** [The app, designed again](redesign.md) replaces this layout step by step. The home is
> [Work](redesign.md#built-step-2-work) now, and the sidebar has a row that leads to it. [A session's
> page](redesign.md#built-step-3-the-session) has no sidebar, and its panel became four tabs beside the conversation. [A bar at
> the top](redesign.md#built-step-4-a-workspaces-page) replaced the sidebar, and each workspace has a page. [Machines and a person's own
> pages](redesign.md#built-step-5-machines-and-a-persons-own-pages) replaced Settings. What is below is how it was.

## What the two apps do

- **Paseo** keeps a few rows at the head of its sidebar (New workspace, History, Search), configurable, and fixed icons
  at its foot (Hosts, Help, Settings). Its own polish round
  ([getpaseo/paseo#5370](https://github.com/getpaseo/paseo/issues/5370)) cuts the rows down ("Search is mostly for
  discovery, since people use Cmd+K"), adds a **+** beside the sidebar's toggle so a new workspace is reachable with
  the sidebar hidden, and asks for Settings to be rethought from its information architecture: destructive actions not
  at the top, the settings sidebar keeping its scroll position. Its Settings replace the app's sidebar with their own,
  headed **Back to workspace**, in two groups (App, and Host with a host picker), and title the page with the section.
- **Orca**'s sidebar is its list of worktrees, with a Search row that opens its palette (its key shown on hover), a
  **+** in the list's section header and Settings and Help in a toolbar at its foot. Its Settings replace the sidebar
  too: **Back to app** at the top, a search over every setting (Enter opens the first result, Escape clears it),
  groups with small headings, and every project listed as its own entry, so a project's settings are one step away.

## The sidebar lists the sessions

The sidebar is the session list now: the app's name, the session search, the workspaces with their sessions (each
workspace's **+** still starts one there), and at its foot the signed-in person, the server switch and Settings.

- **New session**, **All sessions** and **Commands** are a toolbar at the top left of the main pane
  (`MainToolbar` in `apps/nsh/src/Root.tsx`): over the home, and at the start of a session's header, where they sit
  just right of where the rows were. New session shows as the current place on the home, as its row did. Its icon is
  the pen in a square chat apps use for a new conversation, apart from the **+** that starts one in a given workspace.
  On a phone, whose session list is a page of its own, its header has the same three buttons.
- **Open by ID** is a command, **Open a session by ID…**, which asks for the ID in the palette like **Rename…**
  asks for a title. A session's ID, or a link to it (`#/s/<id>`, what **Copy link** copies), pasted into the palette
  offers **Open session …** at once (`sessionIdIn` in `apps/nsh/src/lib/page.ts`). A session the list has opens
  straight away; any other goes through the Open a session page, which checks access and says why it can't open
  one. The **Sessions** page keeps its **Open by ID** button, which now opens that command.
- Keys stand in for the rows people used most: **Ctrl+Shift+O** (**⇧⌘O**) starts a new session, as in ChatGPT,
  beside **Ctrl+O** for Switch session…, and **Ctrl+,** (**⌘,**) opens Settings, as desktop apps do. A button's
  tooltip names its key, as Orca's do (`shortcut` on `IconButton`).

## Settings

On wider windows Settings take the sidebar's place (`SettingsSidebar` in `apps/nsh/src/settings/index.tsx`), so
leaving them is one row in the same spot as the app's name: **Back to app**.

- **Search** narrows the sidebar to results: each section, each setting by its title (the sections' `keywords`,
  which the palette's settings commands match too), each workspace by name, and each workspace's settings on its tabs
  (`workspaceSettings` in `apps/nsh/src/settings/search.ts`), such as **Members · Analytical Engine · Overview**.
  Return opens the first. A result opens its section, or its workspace on the right tab. The phone's list of sections
  has the same search above it. Sections are found by their names in the app's language; the settings in them by
  their English names, as their pages are still English (see [localization](localization.md)). A query's words may
  come in any order, so **analytical members** finds Members on that workspace as **members analytical** does.
- **The sidebar lists sections, not workspaces.** Each workspace used to be listed under **Workspaces**, as Orca
  lists projects, which made the sidebar as long as the person's workspaces were many. A workspace's page now has a
  switcher beside its title (`workspace-switch`), which opens another workspace on the same tab, and search still
  finds each workspace by name.
- **Long pages have tabs, in their address.** A workspace, Profile and a host share one scaffold
  (`apps/nsh/src/settings/tabs.tsx`, the tab sets in `apps/nsh/src/lib/settings-tabs.ts`): the tab is part of the
  page's address (`#/settings/profile/devices`, `#/settings/hosts/<id>/access`), so a link, Back and a reload keep
  it. Short pages (Notifications, Appearance) have none.
- The page is titled with its section and whose it is (the server, **This Mac**, or the workspace's name), as both
  apps title theirs, and the list keeps its scroll position when a row is chosen.
- A workspace's **Delete workspace** moved from its first section to a **Danger zone** at the end of its Overview tab,
  as a host's page has, since destructive actions don't belong at the top.
- A workspace's **Network** tab holds what makes it a network: its ID, its members' devices and which of them this
  device reaches, requests to join, and the relays its owners and admins name. Network access, what agents reach,
  stays under Agents. **Tools** holds its extensions, remote MCP servers and tool groups, which made Agents the
  longest tab; a member lends one of their own MCP servers to the workspace from there (**Lend one of
  mine**), where its servers are.
- **Profile** has four tabs: **Profile** (the person and their name, their skills and templates, with their IDs and
  hosts' defaults under Advanced settings), **Accounts** (connected accounts and remote
  MCP connections, each with the workspaces it is shared with), **Devices** (devices, recovery, backup) and
  **Network**, the person as a network by their ID: each of their devices, whether this device reaches each host and
  how, and the relays this device uses, which were a section of their own (**Relays**) and are only read there.
  Search reaches every tab (`profileSettings` in `search.ts`).
- **A host's page** has four tabs: **Overview** (status, former sessions, danger zone, and its connection ID under
  Advanced settings), **Models**, **Access** (sharing and your tokens, with command grants and admins under Advanced
  settings) and **Setup** (configuration and extensions, with compaction under Advanced settings). A host this app runs
  links its page under Hosts and its page under Local hosts to each other (**On This Mac**, **In Hosts**).
- **Uncommon settings fold under Advanced settings.** The tabs had grown to a dozen sections, most of which few people
  change once they are set up, so each tab keeps what most people use in view and ends with one closed **Advanced
  settings** group (`AdvancedSettings` in `apps/nsh/src/settings/parts.tsx`): a row that names what it holds
  (**Attachments · Prompt cache · Build caches · Archived sessions**), so nothing is hidden without a trace, and that
  opens in place. A host's **Configuration** does the same with its rows (`AdvancedRows`), keeping the command time
  limit, Git credentials and sessions on the host in view, so one save button still covers every row. What went under
  it: what is set once or by few (data export, connections, sub-task sessions, tool groups, attachments, prompt cache,
  archived sessions, relays, a host's command grants, admins and compaction, the person's IDs and hosts' defaults),
  and what the mesh no longer carries out but still lists (presets, push access, build caches). The groups start
  closed on each visit, and mount their sections only once opened, so a tab asks its hosts for nothing it doesn't
  show. Search still finds every setting: its result carries the setting's name (`setting` in `SettingsTarget`),
  and the group that holds that name opens (`revealSetting` and `takeRevealed` in `apps/nsh/src/lib/settings-tabs.ts`),
  on the page already shown too. A request no group took is dropped when Settings open anywhere else, so it can't open
  a group of the same name on the next page. The app's own pointers to a folded setting (the relays note, the compaction
  failure) name the step through Advanced settings. The connector's messages name a setting's place without the tabs
  on the way, as they did before, and the group's row names the setting they point to.
- **This app** (the app's version, platform and updates) moved from Profile to **Appearance**, with this device's
  other settings.
- **Old addresses still open**: `#/settings/mcp-sharing` opens Profile's Accounts and `#/settings/relays` its
  Network tab (`movedSections` in `apps/nsh/src/settings/index.tsx`).

The two sets the settings come in, the server's and this device's, are unchanged: see
[local hosts](local-hosts.md#the-two-sets).

## Left out

- **Escape to leave Settings**, as Orca has: Escape already closes the palette, menus, sheets and dialogs over
  Settings, and an app-wide binding of it would compete with them.
- **Scrolling to the setting found**: a result opens its page at the top. Pages have no anchors to scroll to yet.
- **An app-wide "show advanced settings" switch**, or remembering a group left open: every page would then open on
  whatever was last shown. Each group starts closed instead, and search opens the one that holds what it found.
- **Configurable sidebar rows** (Paseo) and an **onboarding checklist** (Orca): the sidebar has no rows left to
  configure, and the home's first-run alerts already say what is missing.
