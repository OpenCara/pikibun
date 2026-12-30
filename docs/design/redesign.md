# The app, designed again

Status: **built**, in [steps](#steps), a pull request each: [colours and type](#built-step-1-colours-and-type), [Work](#built-step-2-work),
[the session](#built-step-3-the-session), [a workspace's page](#built-step-4-a-workspaces-page), and [Machines and a person's own
pages](#built-step-5-machines-and-a-persons-own-pages). [The layout note](app-layout.md) says how the app was before.

## What it is built around

Nobody approves a session's tool calls, so what matters about a session is **whose turn it is**: the agent's, while it
works, or a person's, once it stopped. The app is arranged by that rather than by workspace.

- **Work** is the first place: what waits for you, from every workspace, then what agents work on, then the rest. A row
  says what the agent last said, and is answered there. A mention in a room, a request to join and an offer to accept
  wait for you as a session does.
- **A session** shows the conversation beside the work it is about: its changes, what it runs, its files. The panel's
  tabs become four. **Next** goes to the next one that waits, in place of a sidebar.
- **A workspace** opens on its room. Its agents, tools, people, network and settings are tabs beside it.
- **Machines** are a place of their own: what runs where, on whose.

What a host decides, and what a request names, stays as it is. This is the app alone.

## Colours

- **Yellow says that it is your turn, and nothing else does.** A session that waits for somebody else isn't yellow.
  Buttons are the text's own colour, so that a page full of them doesn't compete with what waits. The accent was orange,
  close enough to a warning to be taken for one.
- **Teal is an agent at work, violet is merged, red failed.**
- **The page is tinted and what is on it is lighter**, so a card is told from the page by its surface before its border.
- **Every text reads on every surface**: 4.5 to 1 at least, and 3 to 1 for the faintest, which had 2.5 to 1 in the light
  theme. `apps/nsh/tests/theme.test.tsx` holds both themes to it.
- **Pikibun's night theme stays as it was**, as people chose it.

## Type

[Atkinson Hyperlegible](https://www.brailleinstitute.org/freefont/) Next, and its Mono for code, paths and commands. It is
drawn so that letters aren't taken for one another (`Il1`, `O0`), which in this app are IDs, branches and commands.

- **One size larger than before**, and headings are heavier rather than lighter than the text.
- **The files ship with the app**, 74 KB for both: variable fonts, from Google Fonts at
  [`afbb27a8`](https://github.com/google/fonts/tree/afbb27a87bc4be2b0005e17c144831438e82ab37/ofl), packed as WOFF2 and
  otherwise unchanged. Their licence (OFL 1.1, no reserved names) is beside each.
- **They hold Latin scripts.** What they lack (Chinese, Japanese, Cyrillic, arrows) comes from the system's font.
- **A terminal** draws in its own font, as before.

## Built: step 1, colours and type

`src/tokens.ts` has the colours and `src/fonts.ts` the fonts' names, whose files `Root` loads (`src/font-files.ts`). Native Shell draws every text that names no font in its theme's
`font-sans`, so `Root` sets that theme (`componentTheme` in `src/theme.ts`) rather than each text naming one. The same
theme gives Markdown its colours, which were Native Shell's own greys until now, in Pikibun's night theme too.

Yellow isn't kept for your turn yet: warnings (a host that is off, a kept copy) share its token until the steps that draw
their screens.

Checked in the app's tests, in a terminal, and by looking at it in a browser, light and dark. Not checked: the font in the
macOS, Windows, Linux, Android and iOS apps.

## Built: step 2, Work

The app opens on Work (`src/screens/Work.tsx`): the chat box that starts a session, then **Your turn**, **Working** and
**At rest**, from every workspace or the one picked. A phone's session list is headed by Your turn, three at a time. The
sidebar stays until steps 3 and 4 replace it, with a row for Work that says how much waits.

**Whose turn it is** is `sessionTurn` in `packages/client/src/turns.ts`:

| A session | Whose turn |
|---|---|
| Working, or starting | The agent's |
| Another member's, stopped | Theirs: it rests for you |
| Waiting for a password for sudo | Yours, until it is answered |
| Done, failed or idle (someone stopped it), at a time its host says | Yours, until you answer it or put it aside. A session its person started doesn't go from working straight to rest |
| Done or idle, with a schedule to come | Nobody's: it goes on by itself. One that failed still waits for its person |
| Started by another session, and stopped | That session's |
| Stopped, with no time said | Nobody's. A host from before this step says none, and neither does a session that stopped before its host was updated, so an update doesn't bring back everything that ever finished |

- **Since when** is new in a host's answer: it keeps when a session's activity changed (`activityAt`), and says it to an
  app that asks for `times`, since an older app refuses an answer with a field it doesn't know.
- **Putting aside** holds until the session stops again: what is kept is the time it stopped at, in a [private
  preference](mesh-preferences.md) that every device of the person shares. **Put all aside** does it for each thing
  listed, in the workspace shown, and leaves what must be answered.
- **What waits beside sessions** is `GET /api/waiting` (`packages/client/src/mesh-waiting.ts`). A mention waits until you
  write in that room again, whether as a reply or not, or put it aside. For an owner or admin, so do requests to join
  and offers. A host or a room that is slow to answer holds up nothing: it is left out until it answers.
- **A row shows the start of what was said**, three lines of plain words. A press on it opens all of it in the row,
  as Markdown: an agent's last reply as its session shows it, a mention as its room does. Another press closes it.
- **An answer is given in the row**, in a chat box that is always there and shares its draft with the session's own. It is
  sent with the model the session already uses. A password for sudo isn't: the row opens the session, where the whole
  command is shown beside the prompt.
- **One or two replies are offered as buttons** where the agent suggests them: above the chat box in the session, and here on
  one line with **Put aside** and the chat box, which goes under them where the line is too narrow.
  A press sends the button's text at once and leaves what is typed ([how](runner-session.md)).
- **Offers are accepted here**, which the app had no place for except MCP servers. Where an offer needs more than a
  sentence to judge (an MCP server, the workspace's database), the row leads to its page. Each can be refused in its row.
  A refused offer is accepted again on its page where it has one; otherwise its member takes it back and offers it anew.
- **A hidden workspace** is left out of Work, and is shown when it is picked.
- **An answer that names people tells them**, as the room's own chat box does.
- **A mention answered from Work starts no agent**, even where the answer names one. The chat box says so, and that the
  room is where to give an agent a task.

Checked in `tests/turns.test.ts`, `tests/mesh-waiting.test.ts` (over iroh, between three people and two hosts),
`apps/nsh/tests/work.test.tsx`, and by looking at it in a browser. Not checked: the macOS, Windows, Linux, Android and
iOS apps.

## Built: step 3, the session

A session is a page at every width (`src/screens/SessionView.tsx`), pushed over what it was opened from, so Back leads
there. Before, a wide window drew it beside the sidebar and a narrow one as a page, which were two ways through the app.

- **The work sits beside the conversation** from 1,000 points on, once asked for: a session starts with its
  conversation alone, and a button in its header shows and hides the work. Below that, one row of tabs holds both, Chat first.
  Both stay mounted, so a diff stays open and a message stays typed while the other is looked at, and while the window
  changes width.
- **Nine tabs became four.** The pull request and the worktree are both changes. What the agent put online, looked at
  and published are all things to look at. The schedules and the record of what happened are details. A tab with more
  than one part has a small switch, and opens on the likely one: the pull request once there is one, the app while it is
  online, else what the agent looked at or published last (`lastShown` in `src/session-panel/stage.ts`).
- **Someone who may not see the files** gets Details first, and nothing asks the host for changes it would refuse.
- **One button gives the work the window**, where each view had its own.
- **Next** goes round what waits, from this session on, and takes its place in the stack, so that ten sessions answered
  in a row are still one Back from Work.
- **Ask aside is a button, not a mode.** With a mode, what the chat box did depended on a chip pressed some time before,
  and a question could be sent as an instruction. Now the button pressed says which it is.
- **Asking to merge writes a message** in the chat box and doesn't send it: the agent merges, with what it knows of the
  pull request, and the person reads the words first.
- **Back, Escape and a swipe undo one step at a time**: a diff, the full window, the tab, then the page.

Checked in `apps/nsh/tests/session-page.test.tsx`, the panel's tests at the widths of a phone, a tablet and a desktop, a
terminal, and by looking at it in a browser. Not checked: the macOS, Windows, Linux, Android and iOS apps.

## Built: step 4, a workspace's page

**The sidebar is gone.** What it did is in four places, each better at its part:

| It | Now |
|---|---|
| Said what waits | Work, and the count beside it on every page |
| Switched between sessions | **Next**, the command palette, and Work |
| Led to a workspace | A bar at the top (`src/components/Places.tsx`) with the first ones by name, by how wide the window is, and the rest behind an arrow. A phone has a bar at its foot |
| Listed every session, by workspace | A page of its own, **All workspaces and sessions**, in the person's order, with what the sidebar's rows could do: fold, order, hide, select, show the archived, swipe |

- **One list, where there were two.** The sidebar and the Sessions page listed the same sessions and could each do a
  part. The page kept is the sidebar's (`src/screens/SessionList.tsx`), which could do more.
- **A workspace is a page, not a section of the settings.** Its room comes first. Its settings are beside it as tabs,
  since who is in it, what its agents are and what they may use is what one asks about a workspace, and not a preference
  of the app. They are arranged by that question: who acts (**Agents**), with what (**Tools**), who is here (**People**),
  who and what is reached (**Network**). What is left is **Settings**. Six tabs called Overview, Sources, Agents, Tools,
  Sessions and Network came before, and **Sessions** held the schedules and the database.
- **Where sessions may connect is under Network**, beside the devices and the relays, and no longer under Agents.
- **Relays aren't folded away**: under Network they are one of three things, not an exception.
- **A tab is remembered** for each workspace until the app closes, so going back and forth between two compares them.
- **Old addresses still work** (`#/sessions`, `#/settings/workspaces/<id>/<tab>`): each opens the page that has what it had.
- **On a phone, Work starts with one line** that leads to the whole form. The form in its place would push what waits off
  the screen.
- **Side asks were listed under their session** in the sidebar only for a Pikibun server. No host says them in its list, so
  that code went.

Checked in the app's tests, a terminal, and by looking at it in a browser. Not checked: the macOS, Windows, Linux, Android
and iOS apps.

## Built: step 5, Machines and a person's own pages

**Settings are gone as a place.** They were a window over the app with a list of sections, sorted by where each was kept.
A setting is looked for by what it is about, so each is now beside that:

| It was under | Now |
|---|---|
| Hosts, and a host's page | **Machines**, a place in the bars, and a machine's page |
| Profile → Network, and Relays | **Machines → Network** |
| Profile → Your hosts' defaults | **Machines → Defaults** |
| This Mac → Local hosts | **Machines → This Mac**, in the desktop apps |
| Profile, Devices, Accounts | **You**, behind the person's picture, a tab each |
| Profile → Your sessions, Your skills, Templates | **You → Sessions** |
| Appearance, Notifications | **You → Preferences** |
| The settings' own search | The command palette, which finds a setting by its name and opens it, folded or not |

- **Machines says what runs where, on whose** (`src/screens/Machines.tsx`). A row has the machine and how it is reached, the
  sessions that wait or work on it, and whose it is, whom it is shared with and what it offers. One that is off says how many
  sessions sleep on it, and one that keeps a room says to leave it on.
- **A machine that members share is one row**, however many workspaces it is shared with, and has a page of its own, which
  asks only what its workspaces' logs and the machine tell every member. Trusting it with one's account is there, since it is
  decided for one machine at a time. It was in the list before, behind a fold.
- **"Machine" is the place, and "host" stays the word for a machine that runs Pikibun**, in its settings, on the command line
  and in the docs. Every host is a machine, and a person looks for "my Mac", not for a role it has.
- **Yellow no longer means that a host is off.** That is grey: it is a fact, and waits for nobody.
- **From a session, one's own pages and Machines open over it**, so Back leads to the session. From anywhere else they are
  places, as Work is.
- **What everyone reads is apart from what only one's own hosts read.** The name and what commits are made with are on Profile,
  and the environment and instructions on Sessions, each saved for itself. One **Save** wrote both before.
- **Old addresses still work** (`#/settings/hosts/<id>/<tab>`, `#/settings/profile/devices` and the rest). A notification's link
  still says `#/settings/notifications`, which an app from before this step knows too.

Checked in the app's tests, a terminal, and by looking at it in a browser. Not checked: the macOS, Windows, Linux, Android
and iOS apps.

## Steps

| Step | What |
|---|---|
| 1 | Colours and type |
| 2 | Work: whose turn it is, across workspaces, with answers given from the list. A session stays **done** until its next message, so Work needs a way to put one aside |
| 3 | The session: the conversation beside its work, four tabs, **Next** |
| 4 | A workspace's tabs, on its room, and a bar at the top in place of the sidebar |
| 5 | Machines, and a person's own pages |

## Left out

- **A page for each other person**, with the machines they share and the sessions of theirs one can open. Each of these is
  shown where it is used: in a workspace's People, in Machines, and in Work.

- **A strip of the day beside each session**, saying when it worked and when it waited. A host says when a session's
  activity last changed, and keeps none of the changes before it.
- **A file's name in a reply as a link to its diff.** A reply names files in many ways, and a wrong guess would open
  nothing.
