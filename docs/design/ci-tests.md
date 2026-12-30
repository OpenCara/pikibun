# CI's tests in parallel jobs

CI's `tests` job was the critical path of every run: 466-648 seconds over eight runs, while the next slowest job
(`client`) took about three minutes. 85% of it was one step, `pnpm test:coverage`, which ran all of `tests/*.test.ts`
three files at a time (Node's default on the runner's four CPUs): the files' own times added up to 984 seconds in
434 of wall time. No single file dominated: the ten slowest held about half the time, `host-extensions`,
`extension-process`, `managed-extensions` and `runner-queue` first, at 44-62 seconds each. The slow runs were slower in
every file alike, the runner's variance rather than a test's.

## The split

`tests` is a matrix of five jobs, each with the Linux sandbox's prerequisites and Postgres as before:

- `shard-1` to `shard-4` split `tests/*.test.ts` by the time each file took (`scripts/test-shards.mjs pick N/4`): the
  slowest first, each to the shard with the least time so far. A file `tests/timings.json` doesn't name, such as a new
  one, weighs as the median.
- `sandbox` runs `tests/sandbox-conformance.test.ts` (each sandbox's implementation of a session's files against one
  table of cases, about 35 seconds), out of the shards' way. The end-to-end suite that ran after it
  (`pnpm test:connected`, a Pikibun server and a host paired with it) went with the Pikibun server; what hosts and
  apps do together is in `tests/mesh*.test.ts`, in the shards.
- `sandbox` also runs `tests/desktop-xvnc.test.ts`, the desktop helper against a real TigerVNC `Xvnc` (about 2
  seconds), and the shards leave that file out. Only this part installs `tigervnc-standalone-server` and `x11-utils`
  (about 6 seconds, without recommended packages). It sets `PIKIBUN_TEST_XVNC=required`, so the test fails there
  rather than skip if they are missing.
- `tests/no-comments.test.ts`, `tests/pinned-dependencies.test.ts`, `tests/no-conflict-markers.test.ts` and
  `tests/platform-tests.test.ts` run in the `checks` job only (`pnpm check:rules`): they ran in both, and `no-comments`
  alone took 19-27 seconds. The other rule tests `check:rules` runs (the boundaries, request schemas, security and the
  rest) run in the shards as well, for the coverage of the code they load; they take a few seconds together.

Node's own `--test-shard` was tried first: it takes every Nth file of the sorted list, balancing by count, and the slow
files fell together. Four shards took 77, 93, 143 and 193 seconds of tests, the longest worse than three shards; split by
time, the same files add up to about 360 seconds in each.

`tests/timings.json` holds each file's own time in seconds, as Node's runner reports its `test:complete` (the process
with its imports and its tests), recorded by `scripts/test-times-reporter.mjs` in every test job. The `coverage` job
merges them into the run's `test-timings` artifact. The table only balances the shards, so a stale one costs time,
not correctness: when the shards' times drift apart, replace it with `test-timings` from a recent run on `main`.
`tests/test-shards.test.ts` fails while it names a file that no longer exists.

The `platforms` job runs the files whose code differs by platform on macOS and Windows. On a push to `main` its macOS
part runs on our own Mac when the variable `MAC_RUNNER` names it and it is idle; every pull request's run, a run by
hand and the CI a release calls run on GitHub's `macos-latest`, and a release doesn't count a run that used the Mac.
What that machine is, the settings it depends on, what to read before approving a fork's run, and what isn't reset
between its jobs: [CI's own Mac](security-rationale.md#cis-own-mac).

The Mac is moving to a throwaway macOS VM for each job (#870), set up from `scripts/mac-runner`: a launchd loop on the
Mac clones a clean image with tart, registers a just-in-time runner in it for one job, and deletes the VM afterwards,
so the Mac itself never runs a job's code. Its runner keeps the label `MAC_RUNNER` names, so routing and the `changes`
job don't change; until the owner installs it, the runner above keeps running as it is. How it works, the VM's
network, and where the registration credential lives: [Each job in a throwaway
VM](security-rationale.md#each-job-in-a-throwaway-vm).

Per-file selection from a pull request's diff was considered and left out: the slow files depend on
`packages/shared`, so a typical pull request still selected 150-185 of the 233 files, and tests that spawn processes,
read migrations or scan the repository need rules an import graph can't give.

## Coverage

Each job writes its own lcov report; the `coverage` job merges them (`scripts/merge-lcov.mjs`, adding up hits per file,
line and function) into the one `lcov.info` and the summary table as before.

Coverage costs 17-36% of the tests' time, measured on the same runner with and without it (three shards: 109 against
80 seconds, 161 against 132, 162 against 128). With the shards that is about 30 seconds of the critical path, kept for
the summary on every pull request; dropping `--experimental-test-coverage` from pull requests' runs is the step to take
if those seconds matter more.

The merge is exact only where every report agrees on a file's structure. Lines are counted from each process's own
ranges, and the merged count stayed within a tenth of a point of one run's. Branches are not: V8 leaves out a block
whose count equals its parent's, so a file's branches differ between processes, and lcov keeps no ranges to align them
by. The merge pairs a line's branches in order, which leaves some blocks one shard never ran uncovered where one run
would have merged them into a covered parent: branches read about a point lower (86.0% against 87.0% on the first run).
Node's test runner merges the processes' V8 ranges themselves, but only those of the processes it started; it doesn't
report on raw coverage files left in `NODE_V8_COVERAGE` by other runs, so it can't merge across jobs.
