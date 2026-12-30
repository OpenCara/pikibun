# Pikibun in a terminal (`@pikibun/tui`)

Pikibun's client (`apps/nsh`) runs in a terminal too, drawn by [Native Shell](https://github.com/longbridge/nsh)'s
terminal backend ([its TUI docs](https://nsh.dev/docs/tui.md)): the same `App.tsx`, laid out on the terminal's grid of
Cells with ratatui, in the terminal's own font and colors, with the keyboard and the mouse. There is no second client:
the terminal is a device form of its own (`platform.idiom` is `"terminal"`), with the desktop's behavior
(`platform.desktop` is `true`, `platform.os` is the machine's), so the desktop layout, keyboard shortcuts, the command
palette, This Computer and Self host work there as they are.

## Its own package, not the connector's

The terminal app is published as `@pikibun/tui`, apart from `pikibun` (the connector and server CLI), which only gains
`pikibun tui` to start it:

- **It is the app, not the connector.** It is a build of `apps/nsh`, as the desktop and phone packages are, so it is
  released with them (`app-v` tags) and has their version; a fix to a screen ships with the app, not with a connector
  release, and Native Shell upgrades (which move fast) don't wait for one.
- **Native code.** Native Shell's terminal host (`nsh-tui-host`) is a Rust binary for each platform, about 20 MB packed
  as Native Shell publishes it; Pikibun's is built with iroh in it (below).
  The connector is plain JavaScript that every host installs, many of them headless servers that would never draw a
  terminal UI; it stays that way.
- **Different people.** Every member of a workspace may want the terminal app on any computer; only a host's owner
  needs the connector, which holds model credentials and runs the sandbox, and keeps a small surface.
- **The app already finds the connector apart.** This Computer and Self host run a `pikibun` command they find or
  install; they do the same in a terminal.

`pikibun tui` keeps one command to remember: it starts the `pikibun-tui` on the `PATH`, or runs `@pikibun/tui@latest`
from npm (`npx --yes`) when none is, saying so (`packages/cli/src/tui.ts`).

## Packages

`packages/tui/scripts/build.mjs` (`pnpm build:tui`) writes them into `packages/tui/dist`:

- `tui/`, **`@pikibun/tui`**: the launcher (`bin/pikibun-tui.js`, `packages/tui/src`, bundled by esbuild, Node.js 18 or
  newer) and the app as `nsh build App.tsx --release` writes it (`app/bundle.js`, its source map, `capabilities.json` and
  `assets/`), with an `app.json` naming its own id, `com.pikibun.tui`. Its optional dependencies are the four hosts, at its
  own version.
- `hosts/<platform>-<arch>/`, **`@pikibun/tui-<platform>-<arch>`** for `linux-x64`, `linux-arm64`, `darwin-arm64`
  and `win32-x64` (`TUI_PACKAGE_HOSTS` in `scripts/nsh.mjs`): `bin/nsh-tui-host`, [built with the mesh's module](#the-host-is-built-with-iroh),
  with `os` and `cpu` set so npm installs only the computer's own. Native Shell is Apache-2.0, and each carries its
  license. Native Shell also publishes a terminal host for macOS on Intel and Windows on Arm (`NSH_TUI_HOSTS`), which
  the terminal app has no package for: the releases don't build or start it there, and the launcher says so.

This is how esbuild ships its binaries: npm skips the optional dependencies whose `os` and `cpu` don't match, so an
install downloads one host. The launcher resolves `@pikibun/tui-<platform>-<arch>/bin/nsh-tui-host` from its own
package (or takes `PIKIBUN_TUI_HOST`, for a Native Shell checkout's), makes it executable if the unpacking lost that,
and runs it with `--bundle <app/bundle.js>` and its log in the system's place for logs
(`~/.local/state/pikibun/tui.log`, `~/Library/Logs/Pikibun/tui.log`, `%LOCALAPPDATA%\Pikibun\Logs\tui.log`), passing its
own options on (`--no-mouse`, `--points-per-cell`, `--fps`, `--log-file`, `--data-dir`). It refuses to start where its
input or output isn't a terminal, and returns the host's exit status.

### The host's own session

On macOS and Linux the launcher starts the host in a session of its own (`detached`, `hostInOwnSession`): the host draws
and reads through the terminal it inherits, but the terminal is not its controlling terminal. The commands the app
starts need that. This Computer, Self host and installs run `pikibun` through the owner's interactive login shell
(`$SHELL -ilc`), and NSH starts each command in a process group of its own. Under a host that kept the terminal, that
shell is a background job of it: zsh and bash 5, being interactive, wait to be given the terminal (`SIGTTIN`), so the
shell stops before it runs anything. Self host's first start then never ends, the welcome screen's buttons stay disabled,
and nothing on it takes the keyboard. Detached, the host's commands find no terminal, as under a desktop window, and run
as they do there. The terminal now signals the launcher, its foreground job, rather than the host, so the launcher passes
on what the host needs: `SIGWINCH` (resizes), `SIGINT`, `SIGTERM` and `SIGHUP`. On Windows the host stays attached, as a
detached process there gets a console of its own. `tests/tui.test.ts` runs the launcher in a pseudo-terminal with a
stand-in host that starts zsh and bash as NSH does.

`nsh package` has no terminal target (Native Shell 0.7.0), so the package is put together from `nsh build`'s output
and the host. The host loads `bundle.js` as source: it refuses bytecode (`bundle.nshc`) from a file anyone could
replace, so the build leaves that out.

### The host is built with iroh

The app reaches its person's devices and hosts over [the mesh](mesh.md), through iroh in a Rust module of the app
([Native Shell's backing](mesh-native.md)). A terminal host that Native Shell publishes carries no module, so the
terminal app's hosts are built here:

- **`apps/nsh/tui`** is the Cargo workspace of the host: Native Shell's `nsh-tui-host` with the module registered,
  as Native Shell itself writes it for an app with a Rust module (`.nsh/rust/tui`), and `Cargo.lock`, which pins its
  710 crates. It is kept in the repository because Native Shell's CLI, which would write it, doesn't run on every
  kind of computer a host is built on. A terminal build through `scripts/nsh.mjs` fails where Native Shell writes another host than
  the one kept, and `PIKIBUN_NSH_UPDATE_LOCKS=1` writes it again.
- **`packages/tui/scripts/host.mjs`** builds it for the computer it runs on, with plain Cargo: the Rust the module
  pins, `--locked`, symbols stripped. It reads what the file it built is for from the file itself (ELF, Mach-O or
  PE, and the processor), and starts it once with `--help`.
- **`packages/tui/scripts/build.mjs`** packs the hosts it is given (`--built <dir>`), and refuses one that is built
  for another computer than the package it would go into. Given none, it builds this computer's own first. The
  app's bundle is then built to load the module (`PIKIBUN_NSH_MESH=1`), which takes the Rust toolchain too.
  `--prebuilt` takes Native Shell's own hosts, checked against the SHA-256 `scripts/nsh.mjs` pins (`NSH_TUI_HOSTS`,
  `NSH_ASSET_SHA256`), and a bundle that loads no module: that app starts, says it was built without iroh, and
  reaches nothing. It is for checking the packages and the launcher where there is no Rust.
- **`packages/tui/scripts/start.mjs`** starts a packed app with its host on a terminal kept in memory
  (`--headless`) and waits until the app has made its device's key under its data folder, which it does only where
  the host carries the module and the bundle loads it. The `--prebuilt` packages fail it.

Measured on Linux x64: the host built here is 67.9 MB, against 57.9 MB for the one Native Shell publishes; 4 minutes
52 seconds to build on 12 cores with nothing built yet.

### The Linux hosts run on glibc 2.35 and newer

A Linux host links the system's glibc (`libc.so.6`, `libm.so.6`) and needs the newest symbol version of the glibc it
was built with. 0.56.0's `linux-x64` host was built on `ubuntu-latest` after that became Ubuntu 26.04, so it needed
glibc 2.43 and stopped before starting everywhere older (``version `GLIBC_2.43' not found``), Debian 13 and Ubuntu
24.04 included. So:

- The release builds both Linux hosts on **Ubuntu 22.04** (`ubuntu-22.04`, `ubuntu-22.04-arm`, never `ubuntu-latest`),
  whose glibc 2.35 runs on Ubuntu 22.04, Debian 12, RHEL 10 and every newer one. huacnlee/cargo, which builds them,
  needs glibc 2.34. Its `tui-start` jobs start the packed app on 22.04 too, the oldest system it supports. The
  `tui-host` job's Rust cache is named after its runner image as well (`release-app-tui-host-<host>-<os>`): a build
  of the dependencies restored from another image carries that image's C objects and build scripts (and the first
  22.04 arm64 build over the 24.04 cache failed with ``can't find crate for `iroh` ``). It checks its host's glibc
  right after building it, so a pull request's run, which packs nothing, shows it too.
- **`packages/tui/scripts/build.mjs`** refuses to pack a Linux host that names a `GLIBC_` version newer than
  `LINUX_GLIBC` (2.35, in `binary.mjs`), so an image moving under a job fails the release rather than reaching npm.
  Raising it drops the systems older than the new version. The check itself is `scripts/glibc.mjs`, which the desktop
  app's Linux package goes through too, against 2.39 ([mesh-native](mesh-native.md#the-app-itself)).

### Its own data

`app.json`'s `com.pikibun.tui` gives the terminal app a data directory of its own, beside the desktop app's
`com.pikibun.app`: its sign-ins, servers and settings are its own, and the two can run at once without sharing a
storage file. It signs in with a code, as the desktop and phone apps do, and names itself "Pikibun in a terminal" under
**Signed-in apps**.

## What differs in a terminal

`apps/nsh/src/lib/terminal.ts` exports `inTerminal`, read where the terminal needs its own behavior:

- **Updates come from npm.** The app's own updater downloads and swaps in the desktop packages, which a terminal app
  doesn't run from, so it isn't offered (`AppUpdater.offered`); You → Preferences → This app says how npm updates it
  (`app-update-npm`).
- **Web views.** Native Shell draws no `WebView` in a terminal, and reports no error for it either: artifacts show their
  source, as where web views are unavailable, and the session's app (its tunnel) offers to open it in the browser.
- **Attachments.** Native Shell's terminal backend has no file picker, so the chat box has no attach button there
  (`AttachButton`); a pick would only fail.
- **Profile** names the device form `terminal`.

Everything else is the desktop's. Native Shell lays a design made in points out in whole Cells (8 × 16 points each),
shows colors as the terminal theme's meanings, and draws `nsh/base`'s controls in the terminal's forms.

## Tests and releases

- `pnpm test:client-tui` runs `apps/nsh/tests/terminal.test.tsx` with `nsh test --target tui`, on an in-memory terminal.
  The same file runs headless with the other tests (`nsh test` finds every test file, and a test can't tell its
  target): its steps are the same on both, and each asserts what its device form shows, so the headless run checks the
  desktop is unchanged and the terminal run checks the terminal's behavior and its Cells.
- CI's client job also builds `@pikibun/tui` for its runner with `--prebuilt`, which needs no Rust, and starts the
  packaged app in a pseudo-terminal (`script`), where a bundle the host can't load ends the run at once.
- `tests/tui.test.ts` covers the launcher, `pikibun tui`, the package layout with a stand-in bundle, and that a host
  is packed only under the name of the computer its file is built for.
- An `app-v` tag's run (`release-app.yml`) builds each of the four hosts on a runner of its kind (`tui-host`), builds
  the packages from them and packs them where the hosts keep their executable bit (`tui`), starts what npm would
  install on each of the four kinds of runner (`tui-start`, with `start.mjs`), and only then publishes them
  (`npm-tui`): the hosts first, then `@pikibun/tui`, skipping what npm already has, with provenance. A pull request
  that changes how the app is packaged runs all of it but the publishing. A prerelease goes to the `next` dist-tag. npm needs a trusted publisher for `release-app.yml` and
  the `release` environment on each of the five packages, or the `NPM_TOKEN` secret; a package's first publication
  takes the token, as npm sets trusted publishing up only for a package that exists.
