# Hosts survive a bad update (#744)

Pikibun's own sessions tag and release Pikibun, and the app can update the `pikibun` command by itself
(**Update Pikibun's command automatically**, [Updates](../../apps/nsh/README.md#updates)). Before this, a release that
crashed at start left every host the app had updated down until a person noticed: the app installed the new version,
started the hosts again, and only logged that one didn't start. Nothing went back to the version that worked, and
nothing counted a host's crashes.

This note is about the hosts the app starts under **Local hosts**: the app supervises them. A host started with
`pikibun connect` in a terminal or under a service manager gets none of it; whether the command should supervise
itself is #851.

## Decisions

1. **Check a new version before stopping anything.** Once npm's provenance for the new version passed
   ([unchanged](security-rationale.md#automatic-updates-of-the-pikibun-command)), the app installs it into a folder of
   its own beside the one the hosts run (`cli-check` in the app's data folder; `~/.local/share/pikibun/app-cli-check`
   in WSL), and runs it there: `pikibun --version` must print that version, and `pikibun host --check` must pass for
   each host the update would restart (with its `--state-dir`), or once without one where none runs. Only then does
   it stop the hosts and install the version where they run, which npm can take from its cache. A version that fails
   is refused: nothing is stopped or replaced, and the app remembers it as it remembers a rolled-back one (below).
   - `pikibun host --check` is a start-up self-check that serves nothing: it reads the host's configuration
     (`HostSettings`, read only) and loads every extension built into the command (`piki:`) through Pi's loader, as a
     start does, then exits 0, or 1 with what failed. A version from before it answers `host --check` with its
     refusal of an unknown option (or of a missing `--stdio`), which the app takes as "no self-check" and passes on
     `--version` alone.
   - The checked folder is removed once the check is done, passed or not (`rm -rf`, or `rmdir /s /q` on Windows): a
     copy of `pikibun` with what it brings took about 700 MB on a Mac (0.66.2).
   - Why a folder of its own: the hosts keep running the copy they started from, which npm must not replace under
     them (on Windows it can't: their files are in use), and `npm exec` would keep a copy of every version it ran in
     npm's cache, never removed.
2. **Roll back on a failed start.** After the install, the app starts the hosts it stopped and watches each one: it
   must come online within two minutes and stay up for a minute after. A host that doesn't start, fails to start, or
   whose process exits within that minute makes the app go back: it stops the other hosts of that copy, installs the
   version they ran before (the version the app had installed, so one that passed the provenance check or the one
   the app was released with), and starts them again on it. That reinstall is the same `npm install` the app always
   runs, which can take the package from npm's cache; the app keeps no copy of the old files, since it has no write
   access to its command's folder (`nsh.json`) and a second copy would take as much room as the first. During the
   watch a `failed` event counts as a failed start, unlike in decision 3.
   - The version that failed is remembered per copy of the command (`pikibun.commandRolledBack` in the app's storage,
     so it outlasts a restart of the app): no later check installs it by itself. **Check now**, which already tries
     again a version npm failed to install, tries it again too; a newer version on npm is tried as usual.
   - `pikibun.commandAutoUpdatedTo` goes back to what it was, so the app's own next update doesn't reinstall the
     version that failed.
   - The watch covers hosts the update restarted. A host started by hand meanwhile is watched by the crash counting
     below, not this.
3. **Start again after a crash; safe mode after three.** A host whose process exits while it runs, without the app
   asking (not a stop, not a quit, and not a launch that failed before the command was ready), is started again five
   seconds later with the consent it ran with. The third such exit within ten minutes starts it in **safe mode**:
   `pikibun host` is asked (`safeMode` in its start request) to run only the extensions built into the command:
   Pikibun's `piki:` ones at the version it bundles and Pi's built-ins, and no extension installed from npm or Git,
   managed copy or cached package. Installs are refused meanwhile; removals still work, so a person can take out the
   extension that crashed it.
   - Safe mode is saved with the host (`safeMode` in its entry), so it holds through a restart of the app. It ends
     when the host's sandbox or models change, when the host starts on another version of `pikibun`, or on
     **Start normally** on its page.
   - A host that exits again in safe mode isn't started again: the page says so.
   - A command from before safe mode doesn't list `safe-mode` among the features in its `ready` event; the app then
     doesn't send the field (an older host refuses a request it doesn't know) and, at the third crash, starts nothing.
   - A `failed` event (a connector that couldn't start, or lost its lock to another host) isn't a crash: the process
     is still there, and starting it again wouldn't help.
4. **A short journal.** Each update, refused version, rollback and safe-mode start (and the end of safe mode) is
   kept with its time, the versions and the reason (`pikibun.hostJournal`, the newest 40), shown under **Updates and
   recoveries** on the host's page (the entries of its copy of the command and its own), with a line in **Recent
   activity** for each step.

## Bounds

| What | Bound |
| --- | --- |
| A restarted host comes online | 2 minutes |
| It stays up after that | 1 minute |
| Crashes that start safe mode | 3 within 10 minutes |
| Wait before starting a crashed host again | 5 seconds |
| The check's install and each run | npm's install limit (5 minutes); 30 seconds for `--version` and 2 minutes for `host --check` |

## Left out

- Keeping the old version's files instead of reinstalling it (see decision 2).
- Supervising hosts the app didn't start (#851).
- Counting a session's extension worker crashing: that worker is restarted on its next request (#338), and doesn't
  take the host down.
