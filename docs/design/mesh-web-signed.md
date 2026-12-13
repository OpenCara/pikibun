# Signed web builds

Status: built, on the branch of [the cut-over](mesh.md#the-cut-over), for gap 1 of
[the end-to-end evaluation](mesh-e2ee.md#where-it-isnt-worst-first), "whoever serves the web page", as far as a
browser allows. The release signs each web build; a service worker keeps a browser to the signed build it first
took and refuses another that isn't signed or is older; the page that worker serves stops signing with the device
key, and says so, when the site replaces the worker. What a browser doesn't let a page or a worker do is the rest of
the gap, and is written down below with what was measured in Chromium. Choices that are the owner's are marked
**Proposed**; none was confirmed. [What was checked](#what-was-checked) says how each claim was tested and
[Not checked, not built](#not-checked-not-built) what wasn't.

## The gap

A page runs whatever script its origin serves it, and that script signs with the browser's device key while a page
of the origin is open ([what that comes to](mesh-browser.md#what-whoever-serves-the-page-can-do)). Before this,
the web build was plain files that any static server served (`pikibun.com` from the account service's image), and
nothing in the browser could tell the files the release built from any others: whoever controlled the origin, or
put script into it, acted as every browser that opened it. The native apps don't have this hole: their code is the
installed app's, and their updates are signed ([Updates of the desktop app](security-rationale.md#updates-of-the-desktop-app)).

## What is signed

- **The manifest, `web-build.json`**, beside the page. `scripts/nsh.mjs --build-web` (`pnpm build`) writes it last,
  for every build (`writeWebBuild`, `scripts/sign-web.mjs`): the format (`pikibun web build v1`), the build's
  version, and every file the build produced, the compressed copies included, each with its path, its size and its
  SHA-256, in order of path. It has one written form (`webBuildText`, `scripts/web-build.mjs`), and a manifest in any
  other form, with a path that isn't plain names (no `..`, no name starting with a dot, no empty segment), a file
  listed twice or a link in the directory, is refused, by the build and by every reader.
- **The page's policy, `web-policy.json`**, beside the page and listed in the manifest as any file of the build, so
  the manifest's signature covers it. The build writes it (`writePagePolicy`, `scripts/nsh.mjs`) from what the Pikibun
  server sends with its page (`pagePolicy`, `packages/shared/src/page-policy.ts`): the page's
  `Content-Security-Policy` with `relay.pikibun.com` and no relay of a `mesh.json`, and `Referrer-Policy`,
  `Permissions-Policy`, `X-Frame-Options` and `X-Content-Type-Options`. It has one written form (`webPolicyText`,
  `parseWebPolicy`, `scripts/web-build.mjs`): the format (`pikibun web policy v1`) and those headers only, each one line
  of text, the `Content-Security-Policy` always. It is a file of the build rather than a field of the manifest so that
  the manifest keeps its form: a worker or a page of an earlier release, which refuses a manifest of any other form,
  reads a build with a policy as any other build, and doesn't block on the release that brings it (architecture review
  #654, finding 147, decided in #753).
- **The version** is the release's, `PIKIBUN_VERSION` (`1.2.3` or `1.2.3-beta.1`), which the image's build already
  had. A build without it, anyone's own, has none, and is a development build. Versions are ordered as semantic
  versions, a prerelease before its release (`compareVersions`).
- **The signature, `web-build.json.sig`**, is Ed25519 by the release key, `APP_UPDATE_SIGNING_KEY`, over
  `pikibun web build v1`, a newline, the manifest's SHA-256 and a newline (`webBuildMessage`). It is the desktop
  updates' way ([what they sign](security-rationale.md#updates-of-the-desktop-app)) under a heading of its own, so a
  desktop update's signature is never a web build's. Only a manifest with a version is signed, and checked.
  **Proposed**: one release key for both; a key of the web's own would let either be replaced without the other.
- **Who signs.** The image's build, in `release-server.yml`'s `docker` job, in the `release` environment that
  already holds the key: the job passes it to the build as the secret `app_update_signing_key` and sets
  `WEB_SIGNING=required`, and the `Dockerfile`'s web stage runs `node scripts/sign-web.mjs dist/client`. The script
  signs only a directory that is exactly what its manifest lists, and checks the signature against
  `UPDATE_SIGNING_KEY` in `packages/shared/src/update-signature.ts` before it writes it, so a missing or wrong secret
  fails the release rather than ship a page every browser refuses, as `sign-update.mjs` does for the apps.
- **Where it is published.** In the image, served beside the page at `/web-build.json` and `/web-build.json.sig`,
  and as the release run's artifact `web-build-<version>`, taken out of the pushed image. A GitHub artifact is kept
  for the repository's retention (90 days unless set otherwise): the image is the release that lasts.
- **An unsigned build** (development, CI, anyone's own) has a manifest and no signature, and runs as before: its page
  registers no service worker as it loads, and the worker that notifications register answers no request
  ([checked](#what-was-checked)). The build says it is unsigned when it ends, and `verify-web` says so.

## The service worker

`sw.js` is now built (`scripts/web-worker.ts`, bundled with esbuild by `buildServiceWorker`, with the public key it
checks signatures with written in), where it was a file copied as it was. It still shows pushed notifications and
opens their page, as it did. What it keeps is in the browser's Cache Storage of the origin; the logic is in
`scripts/web-keeper.ts`, which the tests run in Node.js.

- **Who registers it.** The page, as it loads, where the site serves a build whose signature verifies and the
  browser keeps none yet (`trusting`), or where the browser keeps one and has lost its worker. Otherwise only turning
  notifications on registers it, as before.
- **Installing.** The worker reads the site's manifest and signature. A build signed by the key it carries is taken:
  each file but `sw.js` and the compressed copies is fetched, checked against its size and SHA-256 and kept; a file a
  kept build already has with the same SHA-256 is copied rather than fetched. A build that lists `web-policy.json` is
  kept with that policy, and one whose policy isn't one in its written form is refused whole, as a file that differs is.
  A build that lists none (one built before it) keeps the page with the policies the site sent with it, as before
  (`Content-Security-Policy`, `Referrer-Policy`, `Permissions-Policy`, `X-Frame-Options`, `X-Content-Type-Options`),
  and nothing else of the site's answer. One file that differs fails the whole build, and nothing kept
  changes. Where the browser already keeps a build and the site now serves one that is older, unsigned, signed by
  another key, or no manifest at all, the worker refuses to install, so the browser keeps the worker it had. Where the
  browser keeps nothing and the site doesn't answer, or answers 5xx, the worker doesn't install either: it can't tell
  whether the build is signed, and a worker installed knowing nothing would keep nothing until its script changed, so
  the next visit registers it again. A worker that has kept a build says so to the pages open.
- **What it keeps.** The build it serves and the one before (for a page still open when the next was taken), and a
  record of which, with the manifest's text and signature, which it verifies again each time it starts: a record
  whose signature doesn't verify is no record. It also keeps the SHA-256 of the `sw.js` it fetched as it installed,
  whether it kept a build then or not, as the script the browser runs, which a build taken later carries over: a
  fetch at that later time would be the site's next script, not the one running. A site that can't be reached, or answers 5xx, changes nothing:
  offline, the kept build is served.
- **The relays, the one thing read from the site.** At each check (as it installs, and on a navigation at most once a
  minute) the worker reads the site's `mesh.json` too, and keeps the relays it names by the rules the Pikibun server
  reads them by (`pageRelaysOf`): each an address the page itself would take as a relay's (`validRelayUrl`: `https://`,
  or `http://` for one without a certificate, no user, query or fragment, no space) whose host a policy can hold as it
  is (`pageRelay`: letters, digits, hyphens and dots, or an IP literal, and a port; never a `;`, `,`, `'` or `*`, which
  would add or replace a directive), at most eight. A site that doesn't
  answer, or answers with an error but 404 or 410 (a 5xx, a rate limit, an edge's refusal), leaves them as they were;
  one whose `mesh.json` isn't there (404, 410, or the page in its place), or isn't JSON, names none.
  The record's relays are checked again as it is read.
- **What it answers.** Every navigation in its scope with the kept page (the app's routes are in the address's
  fragment), with the build's signed policy where it has one, read from the kept `web-policy.json` and checked against
  the manifest each time, and the relays it keeps added to that policy's `connect-src` as origins (`https://` and
  `wss://`, or `http://` and `ws://`; `withPageRelays`), which is all the site changes in it: a result whose directives
  aren't the signed ones, `connect-src` aside, is dropped for the signed policy as it was. A policy without a
  `connect-src` is given none, which would loosen what `default-src` allows. A build that a worker of an earlier
  release took, and kept with the site's policy, is served with the policy it signed all the same. A build without a
  signed policy is served with the policy it was kept with, and no relay added, as before. It answers a file of the
  build with the kept file, and passes on to the site `sw.js`, the manifest and its
  signature, the compressed copies, `mesh.json`, `/api/` and whatever else no build lists. A navigation to `/api/…` or `/console` goes to
  the site with `Content-Security-Policy: sandbox allow-scripts allow-forms allow-popups allow-downloads` added, so
  that page runs in an origin of its own, without the origin's storage, and the device key in it. **Proposed**: the
  mesh's console and the account service's pages work in such a browser as they would on another origin, which
  for the console, which calls the service with its cookies, is not at all; they are served on an origin of their
  own (the preview's) today.
- **Later builds.** On a navigation, at most once a minute, the worker reads the site's manifest again: a newer or
  equal signed build is taken whole, kept, and served from the next load; one it refuses is recorded with its reason,
  and the pages open are told. A worker that keeps nothing (the one notifications registered on a site that was
  unsigned then) reads it too, and takes a signed build once the site serves one. The site serving the kept build again clears the refusal. **Proposed**: a build of the
  same version with other files is taken, as a release built again is; a site could swap two signed builds of one
  version, which are both the release's.
- **For good.** Once a browser keeps a signed build of an origin it refuses that origin's unsigned builds until its
  site data is cleared, which also forgets its device key. A site that changes to a build of its own on purpose
  (a self-hoster leaving the project's image) leaves such browsers on the last signed build, and they say so.
  **Proposed**.

## The page's guard

`scripts/web-guard.ts`, in `mesh-page.js`, starts when the page's part of Pikibun loads, before the app opens the
device key. The page reads what the browser keeps itself (Cache Storage), not by asking the worker.

- **A new worker is checked.** On the registration's `updatefound`, the container's `controllerchange`, and the
  kept worker's message that it saw `updatefound` (the worker that keeps the build hears of its replacement, and tells
  the pages open: [measured](#what-was-measured)), the page fetches `sw.js` itself and hashes it. It lets the new
  worker be only where its script is the one the kept build lists, or the one a signed build at least as new as the
  kept one lists, which is a release's update of the worker.
- **The same old script is caught.** The browser installs a worker only when its script differs from the one it
  runs. So where the page is given the script the browser already ran (`startWorker`, the hash the worker recorded
  when it installed), the site served the browser one script and the page another: it can tell them apart, as the
  browser's fetch says `Sec-Fetch-Dest: serviceworker`, which no page can send ([measured](#what-was-measured)).
  The page reads that script as it starts, from what the running worker noted when it installed (a worker notes it
  whether it kept a build or not), and not later, when the record may already be a newer worker's. A page that started
  with no worker learns it when the first one takes the page, and any page learns the next one when a worker that
  passed the check takes it.
- **Signing waits, then stops.** While a worker is checked, everything the page would sign waits: `openBrowserPeer`
  takes a `guard`, and the prover it gives the client asks it before each signature and each proof
  (`guardedProver`). A worker that fails the check blocks the page for good: nothing more is signed with the key in
  it, and a warning covers it, which says that the site served code that isn't Pikibun's signed build, that the code
  may already have used the key, and to close the page and remove this browser from another of the person's devices
  (Settings, Profile, Devices).
- **A check it couldn't make isn't a compromise.** Where the page can't fetch the new `sw.js`, or the manifest to
  check it against (no answer, or a 5xx), it tries again three times (after 1, 3 and 9 seconds), with signing still
  waiting. Still unanswered, it stops signing on this page as a block does (`unchecked`), and says so as a check it
  couldn't make: load the page again, and tell whoever runs the site if it happens again. It doesn't tell the person
  to remove the browser, which a dropped connection during a release would otherwise have done for nothing. An
  answer that isn't the worker (a 4xx), and a worker no signed build lists, still block as before. A site that
  controls its answers can make a block look like an outage this way; it gains nothing by it, as signing stops
  either way, and a person who keeps getting it is told to say so.
- **A refusal is said.** A build the worker refused is said in a note at the foot of the page, which the person can
  dismiss, with the version the browser runs and why it kept it.
- **A first visit checks nothing.** The page then came from the site, and is trusted as served, and so is the first
  worker it registers. Once that worker has kept the build and said so, the same page watches for its replacement as
  any other does, the first worker taking the page aside.

The block doesn't forget the device key. It would protect from nothing the replaced worker planned for: a worker
can copy a key it can't export into a database of its own, as the proof's did
([measured](#what-was-measured)). Removing the browser from the person's log, from one of their other devices, is
what ends the key. **Proposed**: the page, as it blocks, asks one of its person's hosts to remove it, as a host
removes a browser whose time is up ([what else limits a browser's key](mesh-browser.md#what-else-limits-a-browsers-key-proposed)).
Not built: that is the hosts' part, outside the page.

## The app's realm

Native Shell's web runtime runs the app's own code (`app.<hash>.js`, `browser.<hash>/bootstrap.js` and the facades)
in a hidden frame with no `src`, an `about:blank` document. Chromium 157 lets no service worker control such a
frame, so that code went past the kept build straight to the site ([measured](#what-was-measured)). The build gives
the frame a `srcdoc` of an empty page and waits for it to load first (`controlledRealm`,
`scripts/nsh-web-fixes.mjs`, an [upstream workaround](upstream-workarounds.md)): a `srcdoc` frame is controlled, and
with it every file the app loads came from the kept build. The web smoke test, which enrols a page, starts a session,
picks, drops and attaches files, passes with it.

## What it protects against, and what it doesn't

| When | What the site, or whoever controls it, can do |
|---|---|
| **The first visit** in a browser (or after its site data was cleared, or the browser dropped what the origin kept) | Everything, as before: the page and the first worker are trusted as served. A site that serves an unsigned build there, or a signed build with other code beside it, isn't caught. |
| **Later, with a signed build kept**, the site serving other files, an older signed build, an unsigned build, a build signed by another key, or a manifest that lists files it doesn't serve | Nothing: none of it is loaded. The kept build is served, the refusal recorded and said. Checked for each. |
| **The site injecting script into the page** (a cross-site script in what it serves, a changed `index.html`) | Nothing from the site's files: the page and its scripts are the kept ones. The page's Content-Security-Policy and the other policies are the build's signed ones, whatever the site sends with its page; the site can add relay origins to `connect-src`, and nothing else. A build signed before `web-policy.json` keeps the policies the site sent when it was taken, which a site that then sent a weaker one weakened. |
| **Pages of the origin outside the build** (`/api/…`, `/console`) | Their script runs sandboxed in an origin of its own, without the device key. Measured: `self.origin` there is `null`. |
| **The site serving another `sw.js`** | The browser fetches `sw.js` itself, past the kept worker, on the next navigation, and installs and runs it; nothing a worker or a page does stops it. The new worker's code then has the key at once: the proof's read it, signed with it and copied it 15 to 23 ms after the browser fetched it, even where it then failed its own install. The page the kept worker served blocks a few milliseconds later and says so; it can't undo what was signed, and from the next load the site's worker serves the site's page, which says nothing. What protects the person from then on is the warning, and their removing the browser. |
| **The site serving the browser's update one `sw.js` and the page's check another** | Caught, where the page is given the script the browser had: the page blocks. Not caught where the site gives the page the `sw.js` of a newer signed release that changed it, which a site can do only once such a release exists. |
| **A reload that ignores the cache** (Shift-reload, Ctrl-F5) | Everything: it bypasses the worker (measured), and the page is whatever the site serves. |
| **The worker replaced with no page of the origin open** (an update after a push, after 24 hours) | Not detected by a page. The kept worker hears `updatefound` while it runs, and tells only pages; nothing else is built. |
| **`mesh.json`** | It names the page's relays and isn't signed. A relay reads nothing ([relays](../relays.md)); it learns who talks to whom. The account service's page names those relays in its `connect-src`, read as each page is served, and a browser that keeps a build reads them at each check and adds them to the signed policy's `connect-src` (see below). A site can so let the page connect to up to eight origins of its choosing, which is what a relay is; it can't add a source of script, a frame, or anything else. |

The policy is part of the signed build, so the site can't weaken it, and the one thing it can widen is the relays
(architecture review #654, finding 147, decided in #753). Before, the page was kept with the policy the site sent as
the build was taken, which froze it: a relay the site's `mesh.json` named after a browser kept its build wasn't in
that browser's `connect-src` until it took the next signed build. Now it is from the load after the next check, as
on a page the Pikibun server serves, so what the Relays page counts as allowed (`allowed` in `RelayPlace`, from the
page's `mesh.json` and `relay.pikibun.com`) is what the page's policy allows. A browser still leaves out the relays
its page's policy doesn't name, rather than open its endpoint on one it can't reach. A build signed before
`web-policy.json` still freezes its policy, until the browser takes a build that has one.

So the kept build makes a site that turns hostile, or is broken into, unable to change the page's code quietly: what
it can do is replace the worker, which the person is told of on the load it happens, and which still gives the
site the key for as long as the worker runs. It is trust on first use, and it lasts only as long as the browser
keeps the origin's storage.

## What was measured

In Chromium 157 (headless, Linux, three runs on a developer's computer) and Chrome 158 (CI's runner, once, which
measured the same), by `scripts/web-worker-proof.ts`, against the account service's own static handler
(`createStaticHandler`), with the real web build signed by a key made for the run:

- **The browser's fetch of `sw.js`** happens on the navigation after the site changed it, past the kept worker,
  with `Service-Worker: script`, `Sec-Fetch-Dest: serviceworker`, `Sec-Fetch-Mode: same-origin` and
  `Cache-Control: max-age=0`, so the HTTP cache doesn't hold it back. A page's own fetch can send
  `Service-Worker: script` (it arrived), and says `Sec-Fetch-Dest: empty`, which it can't change.
- **The replaced worker runs over the kept one** at once: its install read the device key from IndexedDB (not
  extractable, as it was made), signed with it and copied the key into a database of its own, 15 to 23 ms after the
  browser fetched its script, in eight runs; the page the kept worker served was seen blocked 28 to 121 ms
  after it (the proof asks every 100 ms or so, so those are when it was seen, not when it blocked). A replaced
  worker that fails its own install leaves the kept one serving, and had the key first all the same.
- **The replaced worker takes the page** about a second after the browser fetched it (1,035 ms here, 1,064 ms in
  CI's Chrome 158), in the two runs that recorded it. In one CI run it hadn't within 30 seconds, after it had
  installed and used the key and the page had blocked; why isn't known, and the proof now records the time, or
  that it didn't within 90 seconds, rather than fail on it.
- **The kept worker hears of its replacement**: its registration's `updatefound` fires in it, and its message
  reached the page.
- **An `about:blank` frame isn't controlled** by the worker (its fetches, scripts and modules went to the site), and a
  `srcdoc` frame is. That was measured once with a page made for it, which isn't kept, after the proof had found the
  app's code (12 files) coming from the site; with the realm's patch the proof checks that none does.
- **Shift-reload** (`Page.reload` with `ignoreCache`) bypasses the worker for the page.
- **A first visit** took the signed build (61 files, about 19 MB, the precompressed copies left out) and the worker
  controlled the page 0.5 to 1.1 s after the navigation, from a server on the same computer.

## What was checked

- **In a real browser** (`node --import tsx scripts/web-worker-proof.ts [--site dist/client] [--json out.json]`, in CI's
  `mesh-wasm` job after `pnpm build`): 23 checks, each asserted, over six browser profiles. The served signed build
  passes `verify-web`. A first visit trusts it and the worker keeps it; the app made its key; once kept, the page and
  every file of the app came from the worker, and the app runs ("Whose device is this?"); a page and an app file the
  site then changed are never loaded; a newer signed build is taken and served; an older one, an unsigned one and one
  whose signature doesn't verify are each refused, the kept build stays and the page says so; a site replacing
  `sw.js` gets its worker installed and run with the key, and the page blocks and refuses to sign; a site serving the
  browser and the page different scripts is caught; a replaced worker that fails its install leaves the kept one, and
  the page still blocks; Shift-reload bypasses the worker; `/console` opens sandboxed; a first visit's page, once its
  worker kept the build, blocks a worker the site replaces before the page is left; a page served from the kept
  build enrols as a browser through a host and iroh's relay (where `iroh-relay` is installed, as in CI; skipped and
  said otherwise); an unsigned build registers no worker, `verify-web` says it is unsigned, and the worker
  notifications register answers nothing and keeps nothing, and takes the signed build once the site serves one. Run
  on a developer's computer three times as it is now, all passed, and in CI's Chrome 158 it passed once and, with
  the same checks, failed once at the wait for the replaced worker to take the page (above), which no longer fails
  it; its form before the last two checks passed three times there and once in CI. Earlier forms passed five times more and failed three times, each for a
  cause found and fixed: the app's realm out of the worker's reach (above), an empty cache the page's reading made,
  and the proof's own wait for a load that a change of the address's fragment doesn't fire.
- **In Node.js**: `tests/web-build.test.ts` (the manifest's form and every refusal, the page's policy the build writes, which is
  the one the server sends with its page, and every refusal of its form, signing and its refusals, the
  heading that keeps an update's signature from being a web build's, versions, the page's base, the worker built with
  its key, `verify-web` against the account service's static handler) and `tests/web-worker.test.ts` (the worker's
  logic over a Cache Storage in memory: what it takes, answers, refuses, copies and keeps, a record that no longer
  verifies, the sandbox, a signed policy served whatever the site sends and whichever worker took the build, one lost
  and fetched again only as signed, one that isn't a policy refusing its build, the relays of `mesh.json` (taken at each
  check and as it installs, only as relays' origins, at most eight, kept where the site doesn't answer, none where it
  names none, checked as the record is read) and a build without a signed policy keeping the site's, a worker that can't tell what the site serves not installing, and one keeping nothing taking a
  signed build later; and the guard: a first visit's page watching once its worker kept the build, a controller
  changed under a page to the old script, first visit, unsigned, an unsigned worker, a signed update of the worker,
  an older one, the same old script, a site that doesn't answer, another script, signing that waits, a lost worker
  registered again, and the prover that asks before each signature). `tests/nsh-web-fixes.test.ts` covers the realm's
  patch.
- **The full app on an unsigned build** (`pnpm test:client-web`) passes with the realm's patch and the guard: it
  enrols, starts a session, picks and drops files, with no page error.
- **In CI**: the image job runs `node scripts/verify-web.mjs` against the image it built, unsigned, through the account
  service with its compression and headers: all 140 files and the root page passed. After a deploy to
  production, `deploy-server.yml` runs it with `--require-signed` and the image's version, and only warns for an image
  from before signed builds, which serves no manifest.

`node scripts/verify-web.mjs https://origin [--version 1.2.3] [--require-signed] [--manifest web-build.json]` reads an
origin's manifest and signature, checks the signature with the release key, fetches every file it lists (`sw.js` as a
browser asks for it) and the page at the root, and names each that differs. It checks what that origin served to
it; it can't tell what the origin serves to anyone else. Against `https://pikibun.com` today it says the origin
serves no manifest: no release with signed builds is deployed yet.

## Not checked, not built

- **Any browser but Chromium 157 and Chrome 158.** Firefox and Safari weren't run. Whether their `about:blank` and `srcdoc` frames
  are controlled, how they fetch a worker's update, and whether Safari keeps Cache Storage past its seven days without
  a visit (it drops a site's storage then, which would make the next visit a first one) are not known here.
- **A release.** No image has been built with the release's secret; the signing step ran with keys made for the
  tests, and the `docker` job's change and the artifact step weren't run. The image job builds it unsigned.
- **A worker replaced with no page open.** The kept worker's `updatefound` was seen with a page open. **Proposed**:
  the kept worker, hearing it, shows a notification where notifications are allowed.
- **Storage the browser evicts.** A browser short of space may drop Cache Storage; the next load is then a first
  visit. Not tried.
- **Two tabs.** One page per profile was open in every run.
- **The app saying which build it runs.** The page says nothing for an unsigned build, as before, and only blocks or
  notes a refusal for a signed one. **Proposed**: Settings shows the build's version and whether it is signed and kept.
- **What the person does.** Nothing checks that a blocked page's person removes the browser.
- **The 3D viewer's script.** The viewer runs in a sandboxed frame of its own ([why](security-rationale.md)), which
  loads `/model-viewer.js`. Where that frame has the page's origin, the worker controls it and the file is the kept
  one; where it has an opaque one, the file comes from the site unchecked and runs without the origin's storage, so
  without the key. Which of the two it is wasn't measured.
