# Pikibun's Native Shell Preview

An experimental client written in TSX on [Native Shell](https://nsh.dev) (NSH, pinned in `scripts/nsh.mjs`) for the
web, iOS, Android, macOS, Windows and Linux. It is a peer of [Pikibun's network](../../docs/how-it-works.md): a device
of its person, enrolled by a code, that keeps their logs and asks their workspaces' hosts, and signs in to no Pikibun
server ([what each screen and call became](../../docs/design/mesh-app-screens.md)). Its web build is plain files that
anything can serve: the one pikibun.com serves and the one the account service's Docker image ships. It replaced the
React web client and the Electron desktop app, which are removed, on `@pikibun/client` and `packages/shared`. See
[the web app](../../docs/self-hosting.md#the-web-app).

Where this page names `/api/…`, it is a name of the app's door (`packages/client/src/mesh-map.ts`), which the logs
this device keeps or a host answers over the mesh: no request leaves the app for a Pikibun server.

What NSH can't do yet isn't in the client: Keychain and Keystore storage
(longbridge/nsh#1061), a system sign-in session (0.6 added `open_auth_session` for Rust apps only, and 0.7 still has none in TSX: a
provider's sign-in page opens in the system browser and comes back to a host instead), and bundling the `pikibun` connector inside the app (the
desktop builds run the installed command instead: see [This Computer](#this-computer)). The iPhone build can take
pushed notifications since NSH 0.7 (`nsh-extra`'s `push`), which nothing sends it now; Android's wait for a push service binding (see
[Notifications while the app is closed](#notifications-while-the-app-is-closed)).

## Run it

From the repository (the scripts fetch the pinned NSH CLI once into `.cache/nsh`; `NSH_BIN` names another):

```sh
pnpm build:client            # the NSH web preview into dist/client
pnpm dev:client              # the app in a window of this desktop, with hot reload
pnpm nsh run --target ios     # or android, web, macos, windows, linux: any `nsh` command, run in apps/nsh
pnpm dev:host                 # a host with a test model, a workspace and a code that enrols the app
```

`pnpm dev:host` (`scripts/dev-host.ts`) starts an unsandboxed host with the fixture model, founds a workspace and
prints a code for the app's first screen; `.local/dev-host.json` has the details. A packaged app links the Rust module
that carries iroh (`ext/pikibun-mesh`); a test, a development run or a build links it only with `PIKIBUN_NSH_MESH=1`,
and otherwise says on its first screen that it was built without it. The web build needs Rust too, for iroh in
WebAssembly (`packages/mesh-wasm`).

On the web the client is plain files, and signs in to nothing: the page is a `browser` device of its person, enrolled
for seven days by a code made for one (**Settings → Profile → Devices → Enrol a browser** in the app, or
`pikibun mesh enrol --browser` on a host), pasted on its first screen or opened as a link (`#/enrol/<code>`); a
browser founds no person. The mesh runs in the page's own JavaScript (`mesh-page.js`, with iroh in WebAssembly beside
it), and keeps its key and its logs in IndexedDB. The page's host (`web/host.js`, NSH's
`web.host`) is the bridge between the app and it, and gives the app the page's address, so the web app's links keep working: `#/s/<id>`, `#/w/<id>/new`,
`#/settings/<section>/<id>`, `#/shared/<token>` (for a device that is nobody's too) and `#/join/<token>`; it also does what NSH's web runtime
can't: the browser's own file chooser for any file, and an image too large for a message drawn again smaller.

Native builds don't sign in to anything either. The first screen (`src/screens/Enrol.tsx`) takes a code one of the
person's devices shows (**Settings → Profile → Devices → Enrol a device**, or `pikibun mesh enrol` on a host), pasted or
opened as a `pikibun://mesh/enrol` link, and asks before it enrols when a link opens it; the app shows such a code
as a QR code too, drawn by its own encoder, `src/lib/qr.ts`, as NSH has none. The same screen connects to a host
found on the same network with that host's token (**Look for hosts**), founds a new identity (**Start as a new
person**, which shows its recovery code once), or restores one from a backup file (**Restore from a backup**). There is
no address to type, no list of Pikibun servers and no switch between them: see [You and your devices](../../docs/accounts.md).

## Design

Quiet chrome in the manner of today's coding-agent apps (Codex, Claude Code, Lody, Paseo), so the conversation and what
needs a decision stand out:

- **Layout**: wider windows have a sidebar of the sessions (**Work**, with how much waits for you, a search, every session by workspace, and at its foot the
  person and settings) beside the main pane, whose toolbar at its top left has **New
  session**, **All sessions** and **Commands**, over **Work**; a session is a page of its own, without the sidebar. With none
  open, the main pane is **Work** (`src/screens/Work.tsx`): the chat box that starts a session, then what waits for you
  from every workspace, what agents work on, and what rests ([why](../../docs/design/redesign.md#built-step-2-work)). In the box what the first message runs with (model, reasoning, access), under it one quiet row of where
  the session lives (workspace, host, sandbox, visibility), and alerts only when something needs a decision. Phones
  stack the session list, headed by what waits for you, then the session. See [the design](../../docs/design/app-layout.md), after Paseo and Orca.
- **Settings**: on wider windows they take the sidebar's place, headed **Back to app**, with a search over every
  section, setting and workspace's settings (`src/settings/search.ts`), each workspace listed under Workspaces, and
  the page titled with its section; phones list the sections, with the same search, and open each as a page.
  A tab's uncommon settings fold into a closed **Advanced settings** group at its end, which search opens
  ([why](../../docs/design/app-layout.md#settings)). Ctrl/⌘ , opens them.
- **Session**: a header with where the session lives and runs and its connection; the transcript in one readable column,
  user messages as bubbles, the agent's replies as Markdown, each tool call one quiet line that opens to its exact text;
  the chat box's pickers (model, reasoning, access) and **Ask aside**
  along its bottom edge: on a phone one line of them, tighter, that scrolls sideways where it doesn't fit, and any hint
  but "Runs as … (you)" on a line under it; a `/` typed first lists its
  [slash commands](../../docs/sessions.md#slash-commands) inside the box, above the text. On macOS and Linux, typing
  while the transcript or a button has the keyboard goes into the chat box (NSH's `captureKeys="text"`), except while a
  sudo prompt shows: NSH moves the typing into the first input it finds, which would be the prompt's password field. Beside it is the
  work (`src/session-panel`): four tabs, whose state is `stage.ts`, always mounted so that a file stays open while the
  conversation is read; under 1,000 points both share one row of tabs.
- **Commands**: the [command palette](../../docs/sessions.md#command-palette) (Ctrl/⌘ K, Ctrl/⌘ O for Switch session…,
  Ctrl/⌘ Shift O for New session, the main toolbar's button) lists every action by name, and opens a session's ID or
  link pasted into it. Screens contribute their commands as data to one
  registry (`src/lib/commands.ts`, `useCommands`) while they are in front, and `src/components/CommandPalette.tsx`
  draws them all: a dialog on wider windows, a sheet on phones, with choices and a line of text asked in the same box.
  The matcher is `packages/client/src/command-palette.ts`; see [the design](../../docs/design/command-palette.md).
- **Review**: **Changes → Pull request** (`src/session-panel/Review.tsx`) is drawn after JetBrains IDEA's pull request
  window, which the React client had no counterpart of: the title, branches and state, then the changed files in NSH's
  `Tree`, grouped by directory and coloured as IDEA colours file statuses (blue modified, green added, grey deleted,
  teal renamed), and a file's diff in NSH's `DiffView`, from the hunks GitHub gives, in IDEA's diff colours (green for
  added lines, grey for deleted ones) with its toolbar: previous and next change, side-by-side or unified viewer, the
  number of differences, previous and next file. Its **Expand to the full window** widens the panel's sheet to the
  window, the tree beside the diff in a `ResizablePanelGroup`; the tree and the patch it draws from are
  `packages/shared/src/pull-request-review.ts`. The **Changes** tab (`src/session-panel/Changes.tsx`) is the same tree
  and diff over what Git sees in a clone of the session's worktree, as IDEA's Commit and Git windows: the uncommitted
  changes, the branch's commits, and one commit's changes, read from the session's host. Under 700 points of width
  (`compactPanel` in `src/session-panel/parts.tsx`) both tabs are a phone's: a list of 44-point rows by directory for
  the tree, and a one-column diff with its controls in a bar at the bottom. `SwipeBack` there is the swipe that goes
  back on touch platforms (a `pan` on the page, and a strip at a diff's left edge for when its lines scroll sideways),
  and `createPanelBacks` the steps Android's back button and Escape take before the panel closes: each tab adds its
  own, and the panel asks them when its sheet is cancelled.
- **Kit**: first drawn as the React web client's. `src/tokens.ts` has its three themes (light, dark and Pikibun's night
  theme) under its CSS variables' names; `src/theme.ts` builds the palettes from
  them, with the type sizes, weights, radii and control heights, and the theme Native Shell's own components and Markdown
  take. `src/fonts.ts` has the app's fonts ([why these](../../docs/design/redesign.md#type)). `src/ui.tsx` names the web class each widget was drawn from
  (buttons, badges, alerts, sections of rows, nav items, chips, pickers on `Menu`: a popup on the desktops and the web,
  a sheet on phones; right-click menus on `ContextMenu` (`RowMenu`), which a finger held on the row opens as a sheet on
  touch screens, its rows taking presses through `rowPress` so that finger's lift doesn't open the row: see
  [upstream workarounds](../../docs/design/upstream-workarounds.md); and on touch screens a session's row in the list
  slides sideways under a finger, as mail and chat apps' rows do, to show its main actions (`SwipeRow`): right, Copy link
  and Rename; left, More (its whole menu) and Archive or Unarchive); `src/icons.tsx` has the same Lucide outlines, drawn
  with `Canvas` as NSH has no icon font. Where
  it differs from the React client on purpose: the sidebar keeps a search box, tool rows
  name what they work on, and message actions open a sheet rather than
  appear on hover.

## Files and the clipboard

- **Attaching**: a file dropped on the chat box or pasted from a file manager is read wherever it is: since NSH 0.7
  the person's drop or paste lets the app read that one path, so `nsh.json` grants no read of the home folder (only
  folders of the app's own data: `updates`, `cli`, `mesh`, `backups`, `exports` and `kept-sessions`). In a browser NSH reads a dropped file itself and hands over its bytes
  (`onFileDrop`'s `files`, `attachDropped` in `src/lib/attachments.ts`). An image too large to go with a message stays
  an image, drawn again smaller as it is attached (from the photo library, whose picker encodes JPEGs at quality 0.7
  so photos mostly fit without it, the file picker, a paste or a drop), so its thumbnail shows what is sent, and again
  as it is sent if the message's images together still don't fit: the page draws it (`page.encodeImage` in
  `web/host.js`) as a PNG when it was one, else as WebP, which keeps transparency and is smaller than JPEG at the
  same quality, or JPEG, at falling qualities and sizes; a canvas that can't encode WebP (older Safari) hands back a
  PNG instead, so WebP is tried only while the browser really makes it. The apps draw it into NSH's
  `OffscreenCanvas` (`src/lib/image-scaling.ts`), which renders PNG only. A WebP that fits goes as it is: the host
  decodes WebP, animated ones too. Where
  that fails (a terminal, the headless tests), or where the host takes no images and the image goes as a file, it is
  attached as the file it is, or refused, as before. A pasted file larger than the box takes
  (`pasteMaxSize`, the workspace's file limit or 64 MiB for images) is left unread and only named, with the same notice
  as a picked one. A refusal (`ERR_ACCESS_DENIED`) now comes only from a host that narrows what the app reads.
- **Copying**: `Clipboard.writeText` says since 0.7 what became of the write; `writeClipboard` (`src/lib/clipboard.ts`)
  fails only on `"failed"`, so `"requested"` (iOS, Android, Linux and terminals, which don't say) counts as copied.

## Test it

```sh
pnpm typecheck                # the repository's types, then `nsh check`
pnpm test:client              # the headless tests: NSH's own engine against a stand-in for the mesh
pnpm test:client-web          # the web build in headless Chrome (CHROME_BIN, or the first on PATH) against a host on this computer
pnpm test:client-tui          # tests/terminal.test.tsx in an in-memory terminal (docs/design/tui.md)
pnpm test:client-macos        # on macOS: the app tests and screenshots in real AppKit windows (apps/nsh/.nsh/screenshots)
pnpm test:mesh-native         # apps/nsh-mesh, a cut-down app with the Rust module, against a host
```

The headless tests open the app through `TestApp.tsx` on a stand-in for its mesh (`tests/harness/mesh.ts`): a device
that is somebody's, whose door answers each name with what the test lists (`tests/fixtures.ts`). The door itself is
checked between apps and hosts in `tests/mesh-app.test.ts`, at the repository's root. `pnpm test:client-live`, which
ran the app against a test-mode Pikibun server, is gone with it.

`pnpm test:client-macos` runs the app and screenshot tests, on that stand-in, in native macOS windows; `--display 1`
names the display. See [Mac test results](MACOS-TESTING.md) for what was observed on a Mac.

`pnpm test:client-web` is the web's own (`scripts/web-smoke.ts`), against a host as `pikibun connect` starts it,
behind iroh's relay on the same computer: a page that is nobody's device asks for a code, a link with one enrols it as
a browser of its person, whose workspace shows, a settings address, the page opened again as the same device, a session
started from the page that runs on the host, a file and an image picked in the browser's own chooser,
and no page errors, Content-Security-Policy violations or console errors on the way. Where the temporary directory's
path is long, Chrome's sockets don't fit: run it with a short relative `TMPDIR`. NSH's headless engine isn't a
browser and has APIs its web runtime lacks, so only this catches the web's own failures.

## Release it

Pushing an `app-v1.2.3` tag on `main` packages the app for every platform (`.github/workflows/release-app.yml`): the
Windows installer ([`windows/installer.iss`](windows/installer.iss), Inno Setup, per user, signed through SignPath), the signed and
notarized macOS `.dmg`, Linux and the signed Android `.apk` on the tag's GitHub release, "Pikibun 1.2.3", which becomes
the latest (`app-v1.2.3-beta.1` makes a prerelease), and iOS to TestFlight, built on GitHub's Xcode 27 image with a
pinned Xcode (`XCODE_VERSION`), since App Store Connect takes only the iOS 27 SDK from April 2027. Its identity is
`nsh.json`'s: the id
`com.pikibun.app` (the iPhone and Android app's before it, so they update in place) and the icon `icon.png`. Signing
and the secrets it needs are in [docs/development.md](../../docs/development.md). To package one by hand, for this
machine's platforms: `pnpm nsh package App.tsx --target macos --sign -` (or `windows`, `linux`, `android`, `ios`; on
macOS `--sign -` signs it ad hoc, which Native Shell 0.10 does only when asked).

## Updates

The macOS, Windows and Linux builds offer a newer release themselves (`src/lib/app-update.ts`, `src/components/AppUpdate.tsx`).
NSH can't read the version a package was built with, so each release stamps it into `src/app-version.ts`
(`node scripts/app-version.mjs <version>`, run by `release-app.yml` before `nsh package`), with the version of the
`pikibun` command it installs into its own folder (`CLI_VERSION`: the latest `cli-v` tag at the release's commit, so its
jobs check out the whole history); a build from the repository is a development build, which offers none, and installs
`pikibun@latest`. The app asks GitHub for the repository's releases at launch and every six
hours, takes the newest published `app-v` one (a prerelease only while it runs one), and shows it on the main page (the home
beside the sidebar, above the chat box; above the session list in a narrow window; **Later** puts it off until the next
launch) and under **Settings → Appearance → This app**. There **Update Pikibun automatically** (`pikibun.appAutoUpdate` in the
app's storage; off by default) skips the offer: a check that finds a release with this computer's package downloads, installs
and restarts by itself. It tries each release once a launch, and never by itself a release that the last launch's update didn't
install (`pending.json` says so), so a broken update can't restart the app at every launch. **Update** downloads the release's package for
this computer into the app's data folder (`updates/`, `capabilities.fs.write`) with a progress bar, in parts of at most
4 MiB that the platform's own `copy /b` or `cat` joins (NSH writes at most 8 MiB at once), checks it against the SHA-256
GitHub publishes for the asset, installs it and quits; the new version starts once the old one has gone.

The `pikibun` command the app installs stays at `CLI_VERSION` unless its owner turns on **Update Pikibun's command
automatically** under Local hosts (`pikibun.commandAutoUpdate` in the app's storage; off by default). With it on, the
app asks npm (`https://registry.npmjs.org/pikibun/latest`) a minute after launch, every six hours after, when it is
turned on and on **Check now**, and where
npm has a newer `pikibun` than the app's own copy (or a copy it installed in WSL) it first checks where npm says that
version came from (`src/lib/npm-provenance.ts`): npm's provenance for it must name this repository, its
`release.yml` and the tag `cli-v<version>`, for the package digest npm serves. A version without it isn't installed,
nothing is stopped, and **Check now** and **Recent activity** say why. Otherwise it checks the version before it stops
anything ([hosts survive a bad update](../../docs/design/host-supervision.md)): it installs it into a folder of its own
(`cli-check` beside `cli`; `~/.local/share/pikibun/app-cli-check` in WSL), runs it there, `pikibun --version` and
`pikibun host --check` for each host it would restart, and removes the folder (`src/lib/command-check.ts`). A version that fails is refused,
and nothing is stopped or replaced. One that passes is installed where the hosts run: the app stops them, installs it
with npm, and starts them again with the consent they ran with, then watches them. A host that doesn't come online
within two minutes, or exits within a minute of it, makes the app go back: it installs the version they ran before
and starts them on it. A version refused or rolled back is remembered per copy (`pikibun.commandRolledBack`), so no
later check installs it by itself; **Check now** tries it again. It never touches a global install it didn't make. The version it installed
is kept (`pikibun.commandAutoUpdatedTo`, put back on a rollback), so the app's own update after it, and installs from the page, keep the newer
one rather than going back to `CLI_VERSION`. Each update, refusal and rollback is in the journal on each host's page
(below).

The download goes through the proxy the computer's own tools use (`src/lib/update-proxy.ts`). NSH's `fetch` is
`NSURLSession` on macOS, which follows the system's proxy settings but not a shell's variables, and ureq on Windows and
Linux, which follows the app process's own `HTTPS_PROXY`, `ALL_PROXY` and `HTTP_PROXY` but not the system's settings; an
app opened from the Dock, the Start menu or a launcher has no shell variables. So before it downloads, the app looks for
the proxy `fetch` would miss: on Windows, Internet Settings' `ProxyEnable` and `ProxyServer` (`reg query`, what
Settings → Proxy and local proxies such as Clash set), unless the app has its own proxy variables; on macOS, the
`https_proxy`, `all_proxy` or `http_proxy` the login shell exports (`$SHELL -ilc`, as This Computer starts `pikibun`);
on Linux, the same, then GNOME's manual proxy (`gsettings`). Where it finds one, curl (`curl.exe` on Windows 10 and
later, through `cmd`, or through `sh`) downloads the package through it, the app reading the file's size for the
progress bar and its bytes for the checksum. Without curl, or where the proxy doesn't carry it (one a proxy app left
set when it quit), `fetch` downloads it directly, as before; a failure says both why, without the proxy's password. `nsh.json` grants the proxy variables
(`capabilities.process.env`), so the app sees its own and its commands get them. A proxy auto-config (PAC) script
isn't read.

Installing it:

- **Windows**: every program the app starts runs in a job that ends with the app, so the app has Task Scheduler run the
  installer instead (`schtasks`, a hidden one-off task that runs on battery too), silently, with `/RELAUNCH`, which
  [`windows/installer.iss`](windows/installer.iss) answers by starting Pikibun once it is installed. The next launch
  deletes the task.
- **macOS**: the app finds its bundle from its own process, copies `Pikibun.app` from the disk image next to it, swaps the
  two, and leaves a relauncher in a session of its own (NSH ends a child's whole process group) that `open`s the new one
  once the app has quit. An app run from its disk image or its download (App Translocation) is asked to move to
  Applications first.
- **Linux**: the same with the app's folder, unpacked from the `.tar.gz` next to it; the relauncher starts it with the
  display's environment (`DISPLAY`, `WAYLAND_DISPLAY` and the like, granted in `nsh.json`). Before the swap, `ldd`
  (where the system has it) checks that the new program finds every library and glibc version it needs here: one
  that doesn't (0.55.0 to 0.57.0 needed glibc 2.43, #808) is refused, and the app that runs stays where it is.

The scripts are in `src/lib/update-scripts.ts`; `tests/app-update-scripts.test.ts`, at the repository's root, runs the
Linux one against a stand-in app and checks both parse. A failed update says why and offers the release page; one that
didn't finish by the next launch says so then.

The `pikibun` command isn't in the package, so an update of the app doesn't carry it: the new version's first start
updates the app's own copy from npm ([below](#this-computer)). The update stops the local hosts as the app quits, keeping
each one's saved resume, and the app, once it is somebody's device, starts them again at launch (`resumeThisComputer` in `Root.tsx`'s `Shell`),
with the consent they ran with.

## What the React client had that this client doesn't

Every page of the React client that Pikibun still has is here: the sidebar and Sessions, a new session, a
session with its header menu and its panel (Details, Files, Browser, Schedules, Activity), a share link, an
invite link, and every settings section (Profile, Notifications, Hosts, Workspaces, Appearance with the Pikibun theme).
Signing in, the password and Administration went with the Pikibun server, and the first screen enrols the device
instead ([what each screen became](../../docs/design/mesh-app-screens.md#the-screens)). What is left out, and why:

- **This Computer**: the desktop builds have it ([below](#this-computer)) as **Local hosts**, this computer's hosts,
  WSL2 on Windows among them. What the Electron app had is left out: installing prerequisites itself, and hosting
  while the app is closed (its tray). Self host, which ran a Pikibun server on this computer, is gone with it
  ([Moving from a Pikibun server](../../docs/local.md)). In a browser there are no such sections.
- **Notifications while the app is closed**: the apps show their person's notifications only while they run
  ([below](#notifications-while-the-app-is-closed)). No host pushes to the iPhone app; NSH's `push` module needs a
  push service binding on Android, and none exists for Firebase yet; on the desktops it isn't available in 0.7.
- **Up** in an empty chat box takes back a queued message on the desktops and in desktop browsers; on phones the
  queue's Edit does.
- **Exports** of a session and of a workspace are downloaded in a browser; the native builds write them to `exports`
  in their data folder and open the share sheet where there is one, and Windows and Linux, which have none, ask where
  to save them (`src/lib/exports.ts`,
  [how](../../docs/design/mesh-exports.md#the-app-and-the-command-line)).
- **OAuth sign-ins** to document providers and remote MCP servers are made by one of the person's own hosts, in every
  build: the host gives the address to open, the app opens it in the browser, and the provider's last page comes back
  to the host's own computer; where the browser isn't on that computer, the address that page went to is pasted in
  the app.

## Notifications while the app is closed

Every build shows its person's [notifications](../../docs/notifications.md) once they are turned on under Settings
(`src/lib/notifications.ts`), and manages their preferences and the browsers told, which their own hosts keep
([the design](../../docs/design/mesh-notifications.md)):

- **The web build** turns them on in the browser: Web Push from one of its person's hosts, through the `sw.js` the
  build ships (`scripts/web-worker.ts`, which also keeps a browser to a signed build:
  [signed web builds](../../docs/design/mesh-web-signed.md)), or while a tab is open.
- **The apps** show them with NSH's `Notifications` while they run: they ask the hosts' feeds every 20 seconds, as a
  browser tab without Web Push does. Pressing one opens its session, and one about the session in front isn't shown.
- **The iPhone and iPad app gets nothing while it is closed on the mesh.** The path below is kept, and taken only
  where the config says `pushesToPhones`, which no host says: pushing to the app needs a sender with the project's
  key for APNs, which is the owner's decision
  ([the phone apps](../../docs/design/mesh-notifications.md#the-phone-apps)). As the Pikibun server had it, the app
  got them in the background and closed, through APNs (`src/lib/push.ts`). NSH's
  `Push` (`nsh-extra`, feature `push`) registers the device and gives its APNs token. The app trades it at Expo's push
  service for an Expo push token, as `expo-notifications`' `getExpoPushTokenAsync` does (`POST
  https://exp.host/--/api/v2/push/getExpoPushToken` with the token, the app's id, the Expo project's ID, a per-install
  ID it keeps in its storage, and whether the build is a development one, which uses Apple's sandbox), and registers
  that as an `expo` device (`POST /api/notifications/devices`, which the app's door refuses for a phone on the mesh). It does so when notifications are turned on, at each launch, and when
  `Push.on("token")` reports a new token. `Push.on("press")` opens the pushed notification's session (the payload
  carries its `path`, as Web Push's does), and `Push.setForegroundPresentation` keeps the session on screen from getting a banner. Turning
  notifications off removes the device. A device Apple or Expo
  doesn't register still gets notifications while the app is open, and Settings says why it gets none closed.

Every client that takes a notification from a feed tells the host that keeps it (`POST /api/notifications/handled`).
Where a phone is pushed to, the iPhone app, while open, shows from the feed only what its own call took, and nothing
already pushed (`pushed` in the feed), so a notification never shows twice on it.

`nsh-extra` is a Rust module, and an app that lists one builds every target from source. So `nsh.json` lists none:
`scripts/nsh.mjs` adds it, with `push` and `share`, for `--target ios`, `macos` and `android`, and the app imports it
at run time (`pushModule`, on iOS only, and `shareModule`), finding none in every other build. See [upstream workarounds](../../docs/design/upstream-workarounds.md). Building for iOS
(`pnpm nsh run --target ios`, `pnpm nsh package App.tsx --target ios`) therefore needs the Rust toolchain with the
`aarch64-apple-ios` target (`aarch64-apple-ios-sim` for the simulator). `tests/push.test.tsx` runs the app against a
stand-in for the module (`tests/harness/push.tsx`), since the headless runner doesn't link it.

## This Computer

Settings come in two sets (`scope` in `src/settings/index.tsx`): the person's (Profile, Notifications, Hosts,
Workspaces) under their name, and this device's (Local hosts in
the desktop builds, Appearance everywhere) under **This Mac**, **This Computer** or, on phones and the web, **This
device**. See [the app's host](../../docs/design/mesh-host-alone.md#the-apps-host); [the earlier design](../../docs/design/local-hosts.md)
is from before the mesh.

In the macOS, Windows and Linux builds, **Settings → This Mac → Local hosts** (This Computer elsewhere;
`#/settings/desktop`, as the React web client's address for it, and `#/settings/desktop/<id>` for one host's page)
makes this computer one or more of your hosts:

- **Several hosts**, each an entry of its own (`LocalHostConfig` and `LocalHosts` in `src/lib/this-computer.ts`; the
  list is `pikibun.thisComputer.hosts` in the app's storage): a name, a sandbox, a state directory, the
  models it offers and whether it was running. Each runs its own `pikibun host --stdio [--state-dir <dir>]` process. The first on this computer
  uses `pikibun connect`'s state directory, and a host found there that no entry has (a terminal's) becomes an
  entry; every other host gets `~/.local/share/pikibun/hosts/<id>`. Entries are checked on load, so a state directory
  that isn't one of those (or `servers/<server>`, what earlier versions made) never reaches a shell.
- **Add a host** in one step, with no code to copy: where the host is nobody's device yet, the app makes a code that
  enrols it as one of its person's devices and hands it straight to the host (`enrol` in the `start` request), once
  everything else is settled (prerequisites, the unsandboxed consent), so a refusal leaves no unused code. A host that
  is another identity's device isn't started. Before it starts one, the form inspects where the host would run,
  so it shows the prerequisites, how sessions would be isolated, and Pi's sign-in where Pi has no model yet.
- **Sandbox per host**: on macOS **No sandbox** or **macOS sandbox** (Seatbelt, experimental), changeable while the
  host is stopped; on Windows **Windows sandbox** (its own, experimental, or none after consent) or **WSL2**, chosen
  when the host is added; Linux uses bubblewrap where it is installed. Each start asks the CLI's own
  `--unsafe-no-sandbox` warning in a native dialog where there is no sandbox.
- **WSL2 on Windows**: such a host runs the command inside a WSL distribution, `wsl [--distribution NAME] --cd ~ --exec
  bash -ilc 'PATH="$HOME/.local/share/pikibun/app-cli/node_modules/.bin:$PATH"; … exec pikibun host --stdio --state-dir …'`,
  so its sessions run in WSL's bubblewrap sandbox with that distribution's Node.js, Pi and Git. The distributions come
  from `wsl --list --quiet` (UTF-16, so the app drops its NULs). **Install pikibun** there installs into
  `~/.local/share/pikibun/app-cli` in WSL, and the app keeps the version it installed per distribution
  (`pikibun.commandUpdatedFor:wsl:<distro>`) to update it with the app, as it does its own copy.
- **Per environment**: the command, its installs and updates, and Pi's sign-in belong to where a host runs (this
  computer, or one WSL distribution: `LocalEnvironment`), shared by the hosts there; the models offered are each host's.
- **Continue a session from here**: a session in a personal workspace whose host, one of the person's own, is offline
  says so (`components/OfflineHost.tsx`). Where that host is one of this computer's, **Start host** starts it.
  Otherwise **Local hosts** opens the page.
- **A session is read from its host**, over the mesh, wherever that host runs: the channel that read a session from
  this computer's host while a Pikibun server couldn't be reached is gone. The app keeps the view of a session it
  showed for the next time it is opened (`src/lib/kept-sessions.ts`).
- **Supervision** ([the design](../../docs/design/host-supervision.md)): a host whose process exits while it runs,
  without the app asking, is started again five seconds later with the consent it ran with. The third such exit
  within ten minutes starts it in **safe mode** (`safeMode` in the `start` request, where its `ready` event lists the
  `safe-mode` feature): only the extensions built into the command run, none installed on the host. Safe mode is saved
  with the host's entry and ends when its sandbox, its models or the version of `pikibun` it runs change, or on
  **Start normally** on its page. A host that exits in safe mode, or whose command can't start in it, isn't started
  again. **Updates and recoveries** on the host's page lists each update, refused version, rollback and start in safe
  mode, with the versions and why (`pikibun.hostJournal`, the newest 40), and **Recent activity** has a line for each.
- **A host's page**: start and stop, its name and whose device it is, its sandbox, **Models offered** (Pi's
  choice, or the ones checked), **Sign Pi in to a provider** (Pi's own `/login`, run where the host runs: its page opens
  in the browser, a device code or API key is asked here, and the credential stays in Pi's configuration there),
  **Prerequisites** with what to run for each missing one, its activity, and **Remove this host**, which stops it and forgets it
  here (not for the one in `pikibun connect`'s state directory); it stays one of your devices until you remove it
  under **Settings → Profile → Devices**, and its
  sessions' files stay in its folder.

The connector isn't in the app: NSH bundles no Node.js. The app runs the `pikibun` command as `pikibun host --stdio`
(`apps/runner/src/host-cli.ts` and `app-host.ts`), and talks to it with JSON lines
on its stdin and stdout (`packages/shared/src/app-host-protocol.ts`), where enrol codes and API keys travel; never its command line.
When the command is missing or too old, the page's **Install pikibun** or **Update pikibun** button runs npm, with the
owner's Node.js, into a `cli` folder of the app's data directory (`npm install --prefix <data dir>/cli pikibun@latest`),
not npm's global folder: nothing needs sudo or a PATH change, and the copy is the app's to update. npm's output goes to
the host's activity, and the command to run in a terminal (`npm install -g pikibun@latest`) shows only when that fails.
The app updates that copy with the app: it keeps the app version that last installed or updated it
(`pikibun.commandUpdatedFor` in its storage), and a release build that starts as another version, with a copy in its
`cli` folder (`node_modules/pikibun/package.json` there, `capabilities.fs.read`), runs the same npm command before
either command starts, at launch (`commandUpdated` in `src/lib/this-computer.ts`, which `CommandChannel` waits for).
The host waits for it, the page says so, and a failure is a warning in the host's activity: the
command at hand runs, and the next launch tries again. A `pikibun` installed from a terminal is never touched.
NSH starts a command without a shell and with the app's own PATH, which on a Mac opened from Finder lacks Homebrew's,
nvm's and npm's directories, so the owner's login shell starts it (`$SHELL -ilc 'PATH=<data dir>/cli/node_modules/.bin:"$PATH"; export PATH; exec pikibun host --stdio'`,
as Terminal would; zsh, bash or sh, else the platform's), and on Windows cmd (`cmd /d /c if exist
cli\node_modules\.bin\pikibun.cmd (…) else pikibun host --stdio`, named from the data directory, its working
directory). Either way the app's own copy wins, and a `pikibun` installed from a terminal runs where it has none. `nsh.json` grants exactly those programs (`capabilities.process`), by name, since it is every
target's and an absolute path of one platform isn't one on another (NSH refuses to build or start with one), and the
environment the connector needs. NSH passes a child only a base set and the names granted, never the whole
environment, and the login shell restores only what the shell profile sets. So `SSH_AUTH_SOCK` and `SSH_AGENT_PID` are
granted too, and on macOS and Linux the command first fills an unset `SSH_AUTH_SOCK` from the GUI session
(`agentSocketImport` in `src/lib/agent-socket.ts`: `launchctl getenv`, `systemctl --user show-environment`), so the
owner's on-host sessions reach their ssh agent (see
[upstream workarounds](../../docs/design/upstream-workarounds.md)). The first host uses `pikibun connect`'s state directory, so a host started from a terminal carries over, and only
one of them runs at a time. Hosting lasts while the app is open, and each host starts again at the next launch if it was running
when the app quit, with the consent given for it then (`src/lib/this-computer.ts`). A `pikibun` too old to take `--state-dir` there is offered
as an update, as one without `host` is.

`tests/this-computer.test.tsx` runs the page against a stand-in for the command that speaks its protocol
(`tests/harness/this-computer.tsx`); `tests/host-cli.test.ts`, at the repository's root, runs the command itself.

## Known gaps, from NSH itself

Each workaround below is on the [list of upstream workarounds](../../docs/design/upstream-workarounds.md), with what tracks it upstream and when to remove it.

- **The web app's realm**: NSH's web runtime (0.7.2 to 0.11.1) runs the app in a frame with no `src`, which no service
  worker controls, so its code would go past the worker that keeps the page to a signed build.
  `scripts/nsh-web-fixes.mjs` gives that frame an empty document of its own; drop the patch once NSH's realm is one.
- **Secure storage**: the device's key and its logs are plain files in the app's data (`mesh`, or NSH's `Storage` where
  that folder can't be written), not in the Keychain or
  Keystore ([nsh#1061](https://github.com/longbridge/nsh/issues/1061)).
- **Types**: NSH (0.4 to 0.11.1) declares `CryptoKey` only as a value; `src/globals.d.ts` declares the type the shared
  code names.
- **Tests**: screenshots need `--target`. Since NSH 0.5 an app imports only files inside its directory, the nearest one
  up with an `nsh.json`: the harnesses in `tests/harness` build with the app's, but the attach test's, which writes
  files to the home folder, has its own in `tests/harness/home`, so `Logo`, the app's only imported file, is in
  `src/logo.tsx`, apart from the kit it imports.

## Layout

- `App.tsx`: the entry. `src/Root.tsx`: the gate that shows the first screen to a device that is nobody's, the navigation stack, the wide layout and the page's routes.
- `src/lib`: whose device this is (`auth.ts`), its mesh (`mesh.ts`, `mesh-engine.ts`), the page's address (`page.ts`), polled resources and actions, the live session,
  drafts, people and the app-wide lists.
- `src/screens`: enrolling, the session list, a session, new session, open by ID, a shared session, joining a workspace.
- `src/settings`: one file per section (`index.tsx` lists them); `src/session-panel`: one file per tab of a session's
  panel (`index.tsx` lists them).
- `src/components`, `src/ui.tsx`, `src/theme.ts`: the transcript, the chat box and the UI kit.
- `web/host.js`: the page's host on the web.
- `ext/pikibun-mesh`: iroh as a Rust module (an nshm) for [the mesh](../../docs/design/mesh.md). `nsh.json` doesn't
  list it: `scripts/nsh.mjs` adds it to every package but the web's, and to a test, a run or a build where
  `PIKIBUN_NSH_MESH=1`, so those need Rust. A cut-down app beside this one
  (`apps/nsh-mesh`, `pnpm test:mesh-native`) proves it against a host. See
  [Native Shell's backing](../../docs/design/mesh-native.md).
