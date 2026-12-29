# The app, designed again

Status: **the direction is decided**, and it is built in [steps](#steps), a pull request each. Step 1, colours and type, is
[built](#built-step-1-colours-and-type). Until a step is built, the app works as [the layout note](app-layout.md) says.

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

## Steps

| Step | What |
|---|---|
| 1 | Colours and type |
| 2 | Work: whose turn it is, across workspaces, with answers given from the list. A session stays **done** until its next message, so Work needs a way to put one aside |
| 3 | The session: the conversation beside its work, four tabs, **Next** |
| 4 | A workspace's tabs, on its room |
| 5 | Machines, and a person's own pages |

## Left out

- **A strip of the day beside each session**, saying when it worked and when it waited. A host's summary of a session says
  what it does now and not when that changed, so it waits for one that does.
