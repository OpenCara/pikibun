# Native Shell prototype: Mac test results

> **Since this report**: it is a record of PR #206, from before the mesh. The app it tested signed in to a Pikibun
> server, which Pikibun no longer has: today's app signs in to nothing, and is a device of its person, enrolled by a
> code ([the app](README.md#run-it), [what each screen became](../../docs/design/mesh-app-screens.md#the-screens)).
> What is below is kept as it was observed.
>
> - **Web**: both findings were fixed on the same branch. The web build is plain files now, a peer of Pikibun's
>   network through iroh in WebAssembly, and `pnpm test:client-web` runs it in headless Chrome in CI: a page that is
>   nobody's device, enrolled by a code, a settings address and a session on a host, with no page errors or policy
>   violations.
> - **Native GitHub sign-in**: gone. The app signs in with neither GitHub, a password nor a code from a signed-in app:
>   its first screen enrols it as one of its person's devices. The GitHub OAuth findings below describe nothing that
>   exists now.
> - **Tests the table names that are gone**: `tests/nsh-web.test.ts`, `pnpm test:nsh` and `pnpm test:nsh-live`,
>   with the test-mode Pikibun server they ran against. `pnpm test:client`, `pnpm test:client-web` and
>   `pnpm test:client-macos` are today's ([Test it](README.md#test-it)).

Tested PR #206 at `063868b8a0650db2afbb3dc0fecc1684e26544d5` on an Apple Silicon Mac running macOS 26.6.2,
Node 26.13.0, pnpm 10.32.1 and Native Shell 0.4.0 (`e626a8d`). The macOS release archive's SHA-256 was verified.
These are observations on this machine, not a claim that every target or the complete repository suite passes.

## Passed

| Check | Result |
|---|---|
| Root `pnpm exec tsc --noEmit` | Clean |
| `tests/nsh-web.test.ts` | 4/4 |
| `pnpm test:nsh` | 14/14, including headless screen walkthroughs |
| App tests with `nsh test --target macos tests/app.test.tsx` | 12/12 on real AppKit windows |
| Screenshot tests with `nsh test --target macos tests/screenshots.test.tsx` | 2/2 after creating the output directory |
| `pnpm test:nsh-live` | 2/2, including server-side token revocation and serving the web package |
| Additional AppKit smoke test against a disposable local fixture server | Native app displayed its fixture session |
| NSH native macOS packaging | Built an ad-hoc signed `.app`; strict, deep `codesign` verification passed |
| NSH web packaging | Built successfully; this does **not** mean it works in a browser |
| Terminal CLI build | Built successfully |

The fixture model is deterministic, not an LLM. Its macOS fixture host is unsandboxed: approving its shell commands
can run them as the local user. No production session, repository change or model invocation was needed.
The full repository test suite was not tested.

## Native GitHub OAuth: not passing end-to-end

The live `https://pikibun.com/api/health` endpoint reported GitHub OAuth configured. Its native sign-in endpoint
redirected to GitHub's authorization flow with the callback `https://pikibun.com/api/auth/github/callback`.

The first native attempt displayed a blank GitHub sign-in sheet. Minimal WebView probes could subsequently render
inline HTML, an HTTPS page and GitHub's login form, both inside and outside a dialog. Repeating the original app
without source changes also rendered GitHub's login form. The first blank view's cause was not established; successful
retries are not a confirmed fix for it.

The later interactive attempt reached the custom-scheme callback, but NSH emitted warnings of this form:

```text
web view navigation to pikibun://auth?[redacted] is not granted
```

The authenticated session list was never observed, and the test ended when the host exited. Reaching GitHub or
receiving a redirect therefore must not be reported as a successful native sign-in. This is consistent with the PR's
known, unverified custom-scheme callback handling. The runtime warning can contain an OAuth code and state, so raw
logs must not be published. The reusable smoke runner redacts URL queries before forwarding runtime output.

The flow uses an embedded web view, not a system authentication session, and requests the server's OAuth scopes,
including `repo` and `workflow`. Users must complete and approve it themselves. Tokens still use NSH's plain storage,
not the Keychain. These prototype limitations remain unchanged.

## NSH web: builds, but does not work in Chrome

The production web package served at `/nsh/` failed to start in real Chrome:

- The response's Content-Security-Policy blocks NSH 0.4's dynamically inserted inline import map.
- The page then reports `Failed to resolve module specifier "nsh"`.
- The runtime also creates blob modules, which the PR's `script-src` does not allow.

A diagnostic, loopback-only reverse proxy that relaxed `script-src` got past the import-map failure. It still left
the app on `Loading...`, although `/api/health` and `/api/me` both returned HTTP 200. This was not a production fix;
neither the original CSP nor the application source was changed for the final tested revision.

All 12 existing app tests also failed with empty view trees under `nsh test --target web`. Those tests were written
for the native/developer-token path; their failure alone does not identify a web application regression.

## Reproduce the native smoke tests

Install the repository dependencies (scripts/nsh.mjs fetches the pinned NSH), then run from the repository root:

```sh
pnpm test:client-macos
pnpm test:client-macos --display 1
```

The run uses a stand-in for the app's mesh (`tests/harness/mesh.ts`) and requires no identity of yours. It creates `apps/nsh/.nsh/screenshots` and writes
only fixture screenshots there. This fixes the earlier workflow's missing output directory and screenshot path outside
the app's ignored `.nsh` directory. When invoking the screenshot tests directly from `apps/nsh`, create
`.nsh/screenshots` first. `NSH_BIN` overrides the pinned `nsh`.

The live test that signed the app in with a code made on the web is gone with the Pikibun server it signed in to.

No credentials, raw authentication logs, screenshots, SDK binaries, local proxy or machine-specific launchers are
included in this report or the reusable tests.
