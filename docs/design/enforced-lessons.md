# Lessons enforced in code

> **From before the mesh.** This note describes Pikibun with a Pikibun server. [Pikibun as a mesh](mesh.md) replaces that server, and [what went with it](mesh.md#what-went-with-the-pikibun-server) says what of this is gone. What a host itself does, in its sandbox and with its sessions, is as described here unless a mesh note says otherwise.

`docs/LESSONS.md` collects what sessions learned the hard way. A lesson is text an agent must remember to read and
follow; where a check, a tool or a hook can do the same, it is cheaper and surer to have it done. This note maps the
lessons that moved into code to what now enforces them, and why each took the form it did. The lessons file keeps a
line for each, naming the mechanism, so an agent that meets the refusal knows why.

## The repository's own checks

| Lesson | Now |
|---|---|
| Sources carry no comments; run `tests/no-comments.test.ts` before pushing | CI's fast `checks` job runs it (`pnpm check:rules`), so it fails within minutes (the `tests` jobs leave it to `checks`); `pnpm check:fast` runs it with lint locally; `piki:pr-flow`'s `pre-push-check` can refuse a push before it passed |
| The `@earendil-works` packages pin each other exactly: upgrade them together, in both manifests and both lockfiles | `tests/pinned-dependencies.test.ts`, in `check:rules` too |
| Run the repository's rule tests before pushing, not one CI round at a time (#633) | `pnpm check:rules` runs every test that holds a rule by reading the repository's files and finishes in seconds: no comments, pinned dependencies, no conflict markers, the platforms list, `authority-boundary`, `package-boundaries`, `request-schemas`, `security`, `static`, `docker-image`, `migrations`, `upstream-workarounds` and `nsh-download`. `pnpm check:fast` runs it after lint, so `pre-push-check` refuses a push that breaks one, and CI's `checks` job runs it within minutes |
| After resolving a merge, search for conflict markers left behind (#644) | `tests/no-conflict-markers.test.ts` fails on a line of a tracked text file that starts with `<<<<<<< `, `>>>>>>> ` or `\|\|\|\|\|\|\| `, or is `=======` alone, naming the file and line; in `check:rules`. Nothing tracked needs an exclusion: a Markdown setext heading of exactly seven `=` would be one, and none is |
| A new mesh, host or sandbox test file goes in the macOS and Windows job's list too (#632) | `tests/platform-tests.test.ts` reads the `platforms` job of `.github/workflows/ci.yml` and fails on a `tests/` file named `mesh*`, `host-*`, `sandbox*`, `native-*`, `windows-*`, `pi-file-tools`, `private-file` or `program-path` that is neither in its list nor in the test's exclusions, each with its reason (`mesh-relay` runs in the `mesh-wasm` job beside its relay), and on a name in either that doesn't exist; in `check:rules` |
| `pnpm --filter pikibun run shrinkwrap` fails under npm 12 | `packages/cli/scripts/shrinkwrap.mjs` copies `package-lock.json` to `npm-shrinkwrap.json` instead of running `npm shrinkwrap`, which npm 12 dropped. The two are the same file under another name since npm 7 |
| Pin only an extension version npm has | `release.yml`'s `npm` job (`scripts/release-prerequisites.ts`) fails the connector's release while npm lacks a pinned version, or has it with another integrity, before anything is published |
| Release the connector before the app that installs it, and wait for npm (#606) | `release-app.yml`'s `prerequisites` job (`scripts/release-app-connector.mjs`) fails the app's release before any platform is built while npm lacks the `pikibun` version that `scripts/app-version.mjs` pins ([below](#release-blockers-and-the-apps-connector)) |
| Don't release while an issue triaged "fix before release" is open (#837) | `release-check.yml` fails every line's release while an issue labelled `release-blocker` or `priority: P0` is open (`scripts/release-blockers.mjs`), unless a run by hand names it in `release-over` ([below](#release-blockers-and-the-apps-connector)) |
| Tests ignore the host's own model provider keys and Pi login (#545) | `tests/setup.ts`, which `pnpm test`, `pnpm check:rules` and CI's test steps load with `--import`, clears the variables Pi reads for them and gives Pi a temporary agent directory; `tests/test-setup.test.ts` fails on a variable the installed Pi reads that the setup doesn't clear ([below](#tests-without-the-hosts-model-credentials)) |
| A release tag starts its workflow once (#634) | Each release workflow queues a tag's runs one behind another (`concurrency` keyed by the tag), and `release-check.yml` says whether the version is released already (`scripts/release-published.mjs`, `tests/release-published.test.ts`): the later jobs then skip, so a second run publishes and deploys nothing and passes. `git_push` with a tag names the workflow runs its push started (below) |
| Rerun a release that only lacked a runner, rather than fix or tag it again (#934) | `release-app-rerun.yml` re-runs an app release's failed jobs while the only trouble is jobs that never got a runner (`scripts/release-rerun.mjs`, `tests/release-rerun.test.ts`; [below](#releases-that-got-no-runner)) |

Listing every such file in the `platforms` job (31 more: 19 of the mesh, the rest of the host and the sandboxes) found what
only Windows showed, fixed in the same change: a checkout there turned line feeds into CRLF, so tests that compare a
file with what generates it failed (`.gitattributes` now checks every text file out with line feeds); the cgroup paths
of `apps/runner/src/resources.ts` were checked with Windows' path rules (now `path.posix`, as they are Linux's); a
host's note about the app's own hosts and a Pi extension's module paths showed `\` (now `~/` and `/`); and some tests
checked POSIX file modes, Linux's GPU devices or a `python3` that `sh` names, or deleted a directory a session still ran
in, where Windows has none of those or refuses it. The job took about two minutes longer on macOS (7.7 against 5.7).

`pre-push-check` gates a `git_push` or `git push` that pushes a branch; one of only tags or deletions, or a dry run,
passes ([its design](piki-extensions.md), note 40).

The prerequisites checks run only for a release, not on pull requests: a pull request that pins an extension version
is merged before that version is released, and that order is right; and the app pins its connector only at its tag.

A release tag started its workflow twice: `docs/development.md` said a tag made through `git_push` starts none, so
agents started each one by hand as well, though the tag's push had started it (a host pushes a tag with its person's
own credential, and only a workflow's `GITHUB_TOKEN` starts nothing). The connector's second run failed on npm's
refusal of a version it has, the server's deployed the preview again, and the app's had to be cancelled before it
released again. Three things now stop that:

- **A second run is a no-op.** The release workflows already queued a tag's second run behind its first. The check now
  looks where the line publishes: npm for `cli-v` and `ext-<name>-v`, GHCR's image tag for `server-v` (asked
  anonymously, so that no workflow needs `packages: read` for it; a private image isn't seen, and is released as before), and for `app-v` the tag's GitHub release with every platform's package and
  its `.sig`, and npm's `@pikibun/tui` at that version (the terminal app, published after its four hosts). Released,
  every later job skips, with a notice that says why, and the run passes. The app counts as released only with every
  package, not the release alone, because a release fails part way (a platform's job, an approval that timed out, the
  terminal app's npm publish, #725): a run on its tag then builds and releases it, and "Re-run failed jobs" keeps the check's
  first answer. What the check can't see (TestFlight) or where a person means to publish again, the server's and the
  app's workflows take `force` when started by hand. The npm lines take none, as npm never takes a version twice, and
  their publish step looks again just before publishing, since npm shows a new version a little late. Where the check
  can't tell (no answer, a private image) it warns and releases, as before.
- **`git_push` says what started.** After a tag's push, the host lists the repository's workflow runs of a push of
  that tag on its commit (`GET /repos/{repo}/actions/runs?event=push&branch=<tag>`) every 5 seconds, for up to 25
  seconds, and the tool's result names them, or says none had started and to look again with `gh run list --branch`
  before starting one by hand, or that it couldn't see. A tag that was there already is looked for once. It is the
  connector's, so it reaches hosts with a `cli-v` release.
- **The docs say what happens**: `docs/development.md` and `docs/LESSONS.md` say a tag's push starts its workflow and
  to start one by hand only when none started.

What CI can't exercise before merge: the workflows' new conditions run only on a release tag. `actionlint` passes on
them, `tests/release-published.test.ts` holds each workflow's later jobs to the check's answer and tests the lookups
against recorded answers, but the first real releases after the merge are the test that npm, GHCR and GitHub answer
as recorded.

### Release blockers and the app's connector

#823 was triaged P1 with "not P0 because nothing has been released with #818 yet, so it can still be fixed before
hosts get it". Three days later `cli-v0.66.0`, `app-v0.58.0` and `server-v0.75.0` were tagged on a commit with that bug,
and hosts ran it until the `cli-v0.66.1` hotfix (#833): "fix before release" lived only in a triage comment, and nothing
in the release process read open issues (#837). Separately, agents tagged `cli-v`, polled npm and only then tagged `app-v`
by hand, because nothing checked that the connector an app installs was on npm (#606).

**Release blockers.** A step of `release-check.yml`'s `check` job, which the four release workflows share, lists the
open issues labelled `release-blocker` or `priority: P0` (`scripts/release-blockers.mjs`) and fails naming each by
number and title.

- It runs after the "Released already" step and only when the version is not released: a second run of a released
  tag still passes without building, and a blocker filed after a release doesn't turn that release's re-run red. It runs
  before CI and any build, so a held release costs a minute, not a CI run. `force` doesn't skip it.
- It reads GitHub's REST issues API with the run's token. A called workflow's token has only what the caller's job
  grants, so each release workflow's `check` job grants `issues: read`, and `release-check.yml` asks for it too. It asks
  once per label, since the API's `labels` filter takes only issues with every label it names, reads every page (by
  the `Link` header, followed only within `api.github.com`, as the token goes with it), and leaves out pull requests,
  which that API lists as issues.
- Where GitHub doesn't answer, it fails. "Released already" warns and releases where it can't tell, as releases did
  before it; a blocker check that did the same would release what it is there to hold. Running it again once GitHub
  answers costs little.
- `priority: P0` holds a release too: its label means broken production, data loss or security. Its fix closes it
  when it merges ("Fixes #n"), so the release that ships the fix isn't held by it; where the issue stays open until the
  release, release over it.
- A person releases anyway by removing the label (seen on the issue, and a re-run of the failed jobs then passes), or
  by starting the workflow by hand on the tag with `release-over` set to issue numbers. Only those are passed over,
  each with a warning in the run: a blocker filed after the person decided still holds, which a `force`-like switch
  would pass over unseen. A value that isn't a list of numbers fails before GitHub is asked; a number that isn't an open
  blocker gets a notice.
- It holds every line, the extensions' too (connectors install them as managed packages). The label's description
  says "the lines it names", but the check can't read which lines an issue names; `release-over` releases a line over
  an issue that doesn't concern it.

**The app's connector.** `scripts/app-version.mjs` pins the app to the `pikibun` of the latest `cli-v` tag at or before
its commit (a release's for a release, a prerelease's too for a prerelease), which the app installs from npm. A
`prerequisites` job in `release-app.yml` runs `scripts/release-app-connector.mjs`, which takes that version from the
same function, `releasedCli`, so the check and the build can't disagree, and asks npm's registry for it as
`scripts/release-published.mjs` does (the version's document, not a cached `npm view`).

- It needs only the check, so it runs beside CI and costs no time when npm has the version. Every job that waits for
  CI waits for it too (every platform and the terminal app's jobs), so nothing is built or published without it. It
  runs on a tag only, as a pull request's build releases nothing, and skips with the rest for a version released already.
- It looks every 30 seconds for up to 15 minutes: npm shows a version a few minutes after its run, and a connector
  tagged shortly before the app is usually there within that time. An npm that doesn't answer fails it too, after the
  same looks. The error says to tag `cli-v<version>` and wait for npm first; "Re-run failed jobs" then finishes the
  run, keeping the check's answer.

What CI can't exercise before merge: both run only on a release tag. `tests/release-blockers.test.ts` and
`tests/release-app-connector.test.ts` test the scripts against recorded answers (blockers, pull requests, pages,
`release-over`, no answer; npm with, without, and late with the version) and hold the workflows to them: each
release workflow's check runs the blocker step with `issues: read`, and every job of `release-app.yml` that waits for
CI waits for `prerequisites`. The first releases after the merge are the test that GitHub and npm answer as recorded.

### Releases that got no runner

Each app release from `app-v0.63.0` to `app-v0.67.0` failed at least once with nothing wrong in it: a macOS job got no
hosted runner in about 15 minutes, and GitHub cancelled it. A person or an agent re-ran the failed jobs each time.
`release-app-rerun.yml` now does.

- **Why it re-runs, rather than ask for fewer runners at once.** #875 put the mesh's three macOS jobs into one. That
  wouldn't have saved these: attempts 3 to 6 of `app-v0.66.0` had one macOS job left, no other workflow of this
  repository was running, and it got no runner for an hour. Only asking again gets one. One after another, the release's
  macOS jobs would also take as long as all of them together.
- **What counts as no runner**: a job that ended `cancelled` with no runner and no step, in a run that ended `failure`.
  A run someone cancelled, or a newer one replaced, ends `cancelled` and is left alone.
- **Any other failure stops it.** Re-running the failed jobs would run the broken one again too, and a person has to
  look at it anyway. CI's two `verify` jobs are the exception: they fail because another job did, so beside a job that
  never started they count for nothing, and that other job, if it failed, counts by itself. A release runs CI on
  GitHub's runners ([CI's own Mac](security-rationale.md)), so its macOS part can lack a runner too.
- **`tui` waits for every host.** `failure()` doesn't count a cancelled job, so `tui` ran without the macOS host and
  failed in its build, which read like a break. It now needs `tui-host` to have succeeded, and `tui-start` needs `tui`. For
  the same reason every job that builds now stops where `check`, `ci` or `prerequisites` was cancelled: it would have
  built, and uploaded to TestFlight, a release nothing had checked.
- **Its bounds**: the run's 12th attempt, or five and a half hours. Then its own run fails and says so.
- **One job follows the release to its end.** What a workflow does with its `GITHUB_TOKEN` starts few other workflows,
  so a run for each failed attempt might stop after the first. If GitHub does start one for each, one waits behind the
  one that follows the release: it finds nothing to do once the release passed, and goes on, within the same 12
  attempts, where the first ran out of time or was cancelled. So cancel the release's own run to stop it all.
- **What its token can do**: `actions: write`, in a workflow that runs `main`'s copy of itself and of the script, takes
  only a run's ID from the event, and follows no pull request's run. A re-run is of the same commit and the same
  workflow file, under the `release` environment's own rules.

What CI can't exercise before merge: `workflow_run` starts only from `main`. The script is tested against recorded
shapes of GitHub's answers, and the first release that lacks a runner is the test of the rest.

### Tests without the host's model credentials

`tests/extension-models.test.ts` failed on any host whose user had a model provider key in the environment (an
Anthropic key, say) and passed in CI, whose runners have none (#545). The test gives Pi a temporary agent directory with
an empty `auth.json`, but Pi also takes a key from the environment, so the host's models appeared beside the fixture's.
Each session that met it spent a checkout of `main` and a CI run to rule it out.

`tests/setup.ts` is loaded with `--import` by every command that runs tests: `pnpm test`, `pnpm test:coverage`,
`pnpm check:rules` and CI's test steps. Before any test file loads, it:

- deletes the variables Pi's providers read for credentials and for where an account is (`providerVariables`: each
  provider's API key, Anthropic's tokens and workload identity, Amazon Bedrock's AWS variables, Vertex AI's Google Cloud
  project, location and credentials file, Azure OpenAI's and Cloudflare's endpoint settings, llama.cpp's server), and
  `PI_CODING_AGENT_SESSION_DIR`;
- points `PI_CODING_AGENT_DIR` at a new temporary directory, removed when the process ends, so the host's
  `~/.pi/agent` (the logins in its `auth.json`, its `models.json` and `settings.json`) doesn't reach a test that loads
  Pi with its defaults.

Node's runner starts each test file in a process of its own with the same `--import`, so each file gets its own agent
directory, and programs a test starts inherit the cleared environment. A test that needs one of these variables sets
it itself: the setup runs before the test file, so the test's own value stands.

`tests/test-setup.test.ts` holds it in two ways. It reads the variable names in the installed Pi's `env-api-keys.js`,
its providers' definitions and its built-in extensions' providers, and fails on one the list lacks, so a Pi upgrade
that reads a new variable names it. And it starts a process with the setup, with every such variable set and
`PI_CODING_AGENT_DIR` at a directory holding a login and a `models.json`, and checks that Pi offers no model there:
CI's runners have none of these variables, so without it CI would never see the setup clear one.

What it doesn't cover: a test file run directly without `--import ./tests/setup.ts` sees the host's environment as
before, so `docs/LESSONS.md` and `docs/development.md` give the command with it. Files outside the agent directory are
still the host's: Vertex AI's application default credentials (`~/.config/gcloud`) and the AWS SDK's profiles
(`~/.aws`) count for Pi only together with a variable the setup clears (the project and location, or `AWS_PROFILE`
and the rest), so they add no model. Giving the tests another `HOME` would have shut those out too, and was left out:
Git and the other programs the tests run read their own configuration from it.

Already enforced before this note, so their lessons only point at the check: migrations for both providers
(`tests/migrations.test.ts`), a bundled extension's version from its latest release tag (`scripts/set-release-version.mjs`), the
upstream workarounds list (`tests/upstream-workarounds.test.ts`), the Native Shell pin (`tests/nsh-download.test.ts`) and
the old file tool names (`tests/pi-tool-names.test.ts`).

## The program tools

See [Tool definitions](tool-definitions.md), notes 11 to 14: a default time limit for test suites and servers, `env`,
the hint to give `directory` when a call failed at the worktree's top for want of a clone's manifest, and the hint that
a process ending with exit 137 was killed, most likely for want of memory. Each is the
connector's, so it reaches hosts with a `cli-v` release.

## GitHub

- **An unclear merge settles itself.** When GitHub doesn't confirm a merge (a timeout, a 5xx, an answer without
  `merged`), the broker reads the pull request again before saying anything. Merged: it reports the merge, with the
  merge commit, but only when the merged head is the commit this call named (a person may have merged another head
  meanwhile, which stays unknown). Not merged, open or closed: a definite refusal (422), so the agent knows nothing was merged and can read
  it and try again. Only a read that fails too leaves the outcome unknown. The capability stays consumed either way: the
  settled answer describes that attempt.
- **An unclear issue settles itself, and a duplicate isn't filed.** An issue's unclear outcome looks for an open issue
  with the exact title, opened by the owner since a minute before the attempt; one found is the answer. Before
  opening, the broker refuses (422 `github_issue_duplicate`, a definite refusal, the tool call not consumed) when the owner opened an open
  issue with the same title in that repository in the last 15 minutes, naming it. Together they make a retry after an
  unclear answer safe, which the lesson "search again before retrying" asked agents to do by hand. An exact title and a
  short window keep it from refusing a different issue.
- **An unclear comment settles itself, and isn't posted twice.** When GitHub doesn't confirm a comment (no answer, a
  5xx, an answer without its id or URL), the host reads the issue's or pull request's newest comments and looks for
  one by the same account with exactly this body, created since the attempt started (less 5 seconds). The start is
  placed on GitHub's clock by the listing's `Date` header, so a host whose clock is off neither misses the comment nor
  takes an earlier one with the same body, such as an earlier "LGTM", for it. One found is the answer, with its URL.
  None found is read again after 5 and 15 seconds, since a request GitHub held may still land; none found then
  leaves the outcome unknown (502), never "nothing was posted": there is no answer from GitHub that proves a POST
  without an answer didn't happen (#724). The host then remembers the attempt for 10 minutes: another comment with
  the same body on the same thread first looks for it, and reports the earlier comment if it landed meanwhile rather
  than post it twice; where that look fails, nothing is posted. Sessions had to list the comments by hand, and one
  that skipped it could post the same answer twice (#578).
- **git_push keeps a branch's open pull request.** `git_push` with `pull_request` first lists the open pull requests
  from its branch, by head alone. With `base` left out it uses the branch's open one, whatever its base, marking a
  draft ready and setting its title and body when `draft: false`; only a branch with none gets a new one against the
  default branch. With `base` given, it uses the open one against that base, and refuses (409) when the branch's open
  pull request is against another base, naming it and its base, rather than open a second one. Several open with
  different bases and no `base` is refused too, naming each. A draft against a long-lived feature branch, marked ready
  without `base`, had opened a second, ready pull request against `main` that the review flow could have merged
  (#615, #622). GitLab, Gitea and Forgejo, Bitbucket, Azure DevOps and GitHub Enterprise follow the same rules
  (#714): `pushComplete` passes `base` only when the push gave one, and each forge lists the branch's open pull
  requests with its own filter (GitLab's `source_branch`, Bitbucket's `q` on `source.branch.name`, Azure DevOps'
  `searchCriteria.sourceRefName`, GitHub Enterprise's `head`). Gitea's list has no filter for the source branch, so
  the host reads the open pull requests 50 a page, at most 10 pages, and keeps the branch's. A pull request from a
  fork's branch of the same name doesn't count. A listing that fails opens nothing. On these forges an open draft
  is reported as it is, not made ready. Where a forge refuses the new pull request, the host lists again and uses
  one against that base if it is there now, since two pushes of the branch can cross.
- **The runner keeps the broker's words.** A GitHub effect the broker refused before reaching GitHub (4xx but 409) is
  `failed` with the broker's reason, such as the rate limit, rather than "outcome is ambiguous", which sent agents
  inspecting GitHub for an effect that never left Pikibun. A 409 (already attempted) and a 5xx stay `interrupted`, now
  with the broker's message. So a refusal the agent should act on, such as a duplicate issue, is a 422, never a 409.
- **What it doesn't see.** A program tool's `git push` of a new branch prints no commit, so that first push isn't
  recognised as the session's own and still ends a `wait: "change"`. Reading the clone's remote-tracking ref instead
  would also take in commits fetched from others; `git_push` names its commit, and a pull request's branch has
  usually been pushed before the wait.
- **A used-up rate limit is remembered.** When GitHub answers an owner's request with its rate limit (`429`, or `403`
  with `x-ratelimit-remaining: 0` or `retry-after`), the server remembers, per token, until `retry-after`, else
  `x-ratelimit-reset`, else a minute, and at most an hour. Until then its reads with that token (`github_read`, the
  repository checks behind `git` and `gh`, pull request states) are refused at once with the reset time, without asking
  GitHub. Agents kept retrying, which spent nothing but a model turn each time and told them nothing new; now each
  refusal says when to come back. It is in memory, like the reads cache, so a restart forgets it.
- **`wait: "change"` past the session's own changes.** A wait returned at once after the agent's own comment or push,
  and agents were told to look and wait again. The waiter now leaves out comments the session posted (`github_comment`,
  `gh pr comment`) and, while the head is a commit it pushed (`git_push`, `git push`), the head and its checks, from
  both the first read and the current one. Anyone else's comment, review or push still ends the wait; checks on the
  session's own push are what `wait: "checks"` is for. What the session did is read from its own operation records, so
  nothing new is stored.
- **`gh` gets past a token a push reset** (#480). A `git_push` with the owner's account resets the owner's GitHub
  token afterwards, and each host's API proxy kept the old one for up to a minute: `gh` answered `401 Bad credentials`
  some seconds after a push, in that session and the owner's others, and agents reported release runs as unchecked.
  The proxy now drops a token the API refuses, asks the Pikibun server for the current one and sends the request
  again, so the command never sees that `401` ([its design](egress.md), "A token the API refuses is dropped at
  once"). It is the connector's, so it reaches hosts with a `cli-v` release.
- **A token reset doesn't sign the owner out.** Anything that met the old token's `401` while a reset was between
  GitHub's answer and the vault's update forgot the sign-in, and the reset then revoked the new token: owners lost their
  GitHub sign-in now and then after pushes. Resets of one owner's token now run one at a time, and forgetting or
  reading the token waits for a running reset ([note 40](piki-extensions.md), "Nothing forgets a token while it is
  being reset"); `push-broker.test.ts` holds a reset between the two and checks the sign-in survives.

## The gh tool

A CLI definition (`packages/shared/src/cli-definitions.ts`) carries `hints` beside `refuse`: each names calls as a
refusal does (`words`, `options`, `short`, `argPattern`), an `outputPattern`, or both, and the text to add. The engine
(`cliRules().hints`) picks them, and the tool adds each as a `Hint:` line after the output, only for a run that ended on
its own with a non-zero exit, or printed nothing: a run that succeeded may quote an error (an issue about it), and one
the tool stopped or a signal ended names its own reason. A result takes at most four hints, so a faulty served
definition can't crowd out the output, and a hint's patterns are bounded like a refusal's (their number, their length,
the output they read and the time they take: [extension planes](extension-planes.md#phase-4-as-built), "Patterns run
bounded"), so one can't stall the connector either.

- **A TLS certificate failure** (#434). Output with `tls: failed to verify certificate` or `x509: ` gets a hint: the
  host's certificate store or an intercepting proxy refused GitHub's certificate, retrying won't help, the brokered
  tools (`github_read` with `wait`, `github_comment`, `github_issue`, `github_merge`) still reach GitHub through the
  Pikibun server, and the host's owner fixes the host. Agents had taken it for GitHub being down or a failed check.
  It isn't reported in the host's health: that needs a report field and a place in Machines, more than a hint.
- **GitHub at a non-public address** (#525). Output with `does not resolve to a public address`, the session network's
  refusal when the host's DNS gives GitHub no public address (no answer, or a private, loopback or otherwise
  non-public one outside the fake-IP range), gets a hint: retrying won't help, the GitHub tools (`github_read` with `wait`, `github_comment`,
  `github_issue`, `github_merge`) still work because the host calls GitHub for them itself, outside the session's
  network, and the host's owner fixes the host's DNS (a proxy's fake-IP mode answering in `198.18.0.0/15`, which the
  host's **Fake-IP proxy** setting can trust). An issue-watcher run had triaged nothing, retrying `gh` until it stopped.
- **`view --comments`** (#466). `gh issue view` and `gh pr view` with both `--comments` and `--json` are refused before
  anything runs, naming `--json comments` alone; a view with `--comments` that fails or prints nothing gets a hint
  naming `--json comments` and `gh api repos/<owner>/<name>/issues/<n>/comments`.
- **`401 Bad credentials`** (#480). Output with `Bad credentials` or `HTTP 401` gets a hint: usually a `git_push`
  just reset the owner's token and the host still held the old one, which is not a lost sign-in and passes within a
  minute; git still works (`git ls-remote --tags origin` confirms pushed tags), `github_read` reads a pull request and
  waits for its checks, and a `401` that lasts minutes is one to tell the person about. On a connector whose proxy
  replaces a refused token itself (under GitHub, above) the hint is for what is left: a token the Pikibun server keeps
  giving though GitHub refuses it.

Served definitions add hints as they add refusals: a connector applies its own and the served ones, each text once.
A connector's parser passes over a whole definition with a key it doesn't know (silently before the review's finding 72
was fixed; since then the host's log names the definition and the key), so one from before `hints` would lose every
served `gh` rule. The Pikibun server therefore serves `hints` only to a connector that asks
(`cliHints: true` in the body of `/api/connectors/self/tools`) and leaves the key out otherwise. The new refusal is an
ordinary `refuse` rule, so older connectors apply it once the Pikibun server is deployed; the hints need a `cli-v`
release.

## What stays text

Lessons that need judgement stay in `docs/LESSONS.md`: how to word things for people, which release lines a fix needs,
when to stop for a decision, what to say was checked and what wasn't.
