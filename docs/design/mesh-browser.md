# A browser as a peer of the mesh

Status: part 5b of [step 5](mesh.md#step-5-in-parts) is built, on the branch of [the cut-over](mesh.md#the-cut-over):
iroh for a browser, the browser's half of its keys, and a proof of both in a real browser (`packages/mesh-wasm`).
The first half of part 5d is built on it and **not settled**: the mesh's own client in a page, with its logs in
IndexedDB; the host's half of a browser's key; and what else limits that key. Several of its choices are the owner's
to make and are marked **proposed** where they are described, and two things it changes are ones other parts of
the branch were built on, which were mended to them
([What it changed for the other parts](#what-it-changed-for-the-other-parts)). [What was checked](#what-was-checked) says how each
claim here was tested, and [Not checked, not built](#not-checked-not-built) what wasn't, which includes one failure
whose cause isn't known.

Decision 10 of [the mesh](mesh.md#decisions) makes a browser a peer with a device key of its own, reached only through
a relay, whose key the page can use but not export. Nobody had tried any of it: iroh publishes no package for a
browser, and all that was known was that iroh's own demonstration page had reached a Node.js endpoint. This note is
what trying it found.

## What the owner is asked

Each of these is built, and is the owner's to confirm or change. None was confirmed.

1. The device key signs for each connection, over a nonce the host chose, and a proof lasts fifteen minutes
   ([a nonce, not a time](#a-nonce-from-the-host-not-a-time-proposed), [how long](#how-long-it-lasts-proposed)).
2. Only a browser connects with a key it proves, and a browser only so ([what a host accepts](#what-a-host-accepts), 5).
3. A code says what it enrols: a browser, or a host or an app ([the same section](#what-a-host-accepts)).
4. A browser isn't dialled, accepts no connection and shows no code, an invitation included
   ([A browser isn't dialled](#a-browser-isnt-dialled-proposed)).
5. In a workspace's log a browser's key counts as an admin's at most
   ([What else limits a browser's key](#what-else-limits-a-browsers-key-proposed)).
6. A host removes a browser from its person's log once its time is up, the first host at once and each next one
   an hour later ([a browser whose time is up](mesh-hosts.md#a-browser-whose-time-is-up)).
7. Only hosts sign where they are reached, against decision 9's wording, and a host tells the devices connected to
   it of changes ([Where it is reached](mesh-apps.md#where-it-is-reached)).
8. A peer is asked on a connection it opened, which every implementation then has to answer on
   ([which connection carries a request](mesh-apps.md#which-connection-carries-a-request)).
9. A host tells any device which of the workspaces it keeps that device may read, where it told only its own
   person's devices ([whose device it is](mesh-apps.md#whose-device-it-is)).
10. A host fetches a log it doesn't keep when one of its own person's devices, a proven browser included, says it
    changed ([Where it is reached](mesh-apps.md#where-it-is-reached)).
11. The rules stay at version 1, though they changed ([The logs and their rules](mesh-log.md)).

Numbers 7 and 8 are the two that [other parts had to be mended to](#what-it-changed-for-the-other-parts).

## What works

iroh's Rust crate, at 1.6.0, compiles for a browser as it is, and a page that runs it is a peer of a host that runs
iroh's Node.js binding (@number0/iroh 1.2.0, which hosts use): the two builds of iroh agree. Part 5b found that with
a client of the protocol written by hand for the page. Now the page runs the mesh's own client, `MeshClient` over
`MeshEndpoint`, the code an app runs ([an app's side](mesh-apps.md#an-apps-side)), with nothing of the protocol
written again. In Chromium 157 and in Chrome 158, through iroh's relay on the same computer, and in one run through
iroh's public relays, a page:

- opened its device key, what it keeps, and an endpoint whose key was made for that page load, and reached a relay;
- connected to a host by its address (device key and relay), proved its device key for that connection, and was
  answered a ping;
- was enrolled by a code (`pikibun mesh enrol --browser`) as a `browser` device, which the host's person's log then
  listed with the seven days a host gives one and with no address;
- fetched that person's log and the workspace's, kept them in IndexedDB, checked every signature and computed their
  states with the rules of `packages/shared`, the same code a host runs;
- listed the workspace's hosts and their sessions, started a session, read its view, sent it a message and followed
  the view by what changed until the answer was there;
- signed a change to the workspace that reached the host, and was refused each change a browser's key doesn't make;
- heard of a change the host made, on the connection the page had opened, without asking;
- opened again, found its key and its logs, connected with another key and proved the same device;
- and, once its time was up by the host's clock, learned that the host had removed it, was refused, and forgot its
  key.

The page and the host need not share a relay: in most of part 5b's runs the page chose iroh's relay in the western
United States and the host the one in Europe. In this part's one run through the public relays the page chose the
same one again; which the host chose wasn't recorded.

No browser but those two ran any of this. Part 5b's proof, with its hand-written client, also ran in Firefox 159;
the proof as it is now didn't ([Not checked, not built](#not-checked-not-built)).

## The package

`packages/mesh-wasm` holds five things.

- **A Rust crate** (`src/lib.rs`), compiled to WebAssembly with wasm-bindgen. It wraps the part of iroh that the
  mesh's endpoint uses and nothing else: an endpoint, connections, two-way streams. It applies iroh's minimal preset,
  as a host does, so it never uses iroh's lookup service: it doesn't publish itself, and a peer is dialled only by a
  full address. It takes the most streams a peer may hold when the endpoint is made, which is before any handshake
  ([whether that holds](#not-checked-not-built) isn't settled).
- **The transport** (`src/transport.ts`): `browserTransport(loadMeshWasm({ module }))` is a `MeshTransport`, the
  one interface of `packages/shared/src/mesh-transport.ts`, which it imports: the copy part 5b carried is gone.
- **The browser's keys** (`src/browser-device.ts`): [The key that can't be exported](#the-key-that-cant-be-exported).
- **The browser's storage** (`src/browser-storage.ts`, `src/browser-database.ts`): IndexedDB behind the two
  interfaces a device keeps things through ([What a browser keeps](#what-a-browser-keeps)).
- **The client in a page** (`src/browser-peer.ts`): `openBrowserPeer({ wasm, name, relays })` opens the device key,
  the storage and `MeshClient` ([an app's side](mesh-apps.md#an-apps-side)) as a device of kind `browser`, whose
  endpoint has a key made for that opening and proves the device key on each connection. Its `forget()` closes the
  client, clears the storage and deletes the key. A page is to call it before it asks to be enrolled again
  ([why](#what-else-limits-a-browsers-key-proposed)); nothing calls it by itself.

Where it differs from the Node.js binding, as `apps/runner/src/mesh/iroh.ts` puts that behind the same interface:

| | Node.js binding | In a browser |
|---|---|---|
| Bytes | Arrays of numbers | `Uint8Array`, copied into and out of the WebAssembly's memory |
| Relays | iroh's public ones, named ones, or none | iroh's public ones or named ones. `"none"` is refused: without a relay a browser reaches nobody |
| Where it listens | `bind` | Refused: a browser has no socket to bind |
| A peer's own addresses | Dialled, for a direct path | Taken and unused: every path is a relay's |
| Stopping a stream being read | Waits behind the read in flight, up to 15 seconds for a watch | At once: the read in flight is given up (within a millisecond, measured) |
| Resetting a stream being written | Waits behind the write | At once, the same way |
| Stream limits | Only once a connection is accepted: `streams`, given when the endpoint is made, is taken and unused | Told to iroh when the endpoint is made, and again by the same call once a connection is accepted. The contract's case for it runs here only, and [failed once](#not-checked-not-built) |
| A relay by plain `http://` | Allowed | Refused where the page itself came over HTTPS, as the browser would refuse it without saying why |

### Building it

`node packages/mesh-wasm/build.mjs` compiles the crate and writes `pkg/` beside it: `mesh_wasm_bg.wasm`, the
JavaScript that loads it, and `built.json` with their sizes. `pkg/` isn't committed: whatever serves the page builds
it, as CI's `mesh-wasm` job does. The build takes about a minute from nothing on a 12-thread computer.

What it needs, and pins:

- **Rust 1.100.0** with the `wasm32-unknown-unknown` target (`rust-toolchain.toml`; with rustup, cargo installs both
  by itself). The system's own Rust won't do where it has no such target.
- **clang**, for the C in `ring`, which iroh's TLS uses.
- **wasm-bindgen 0.2.130** as a command (`cargo install wasm-bindgen-cli --version 0.2.130 --locked`), the version
  of the crate; the build refuses another. `CARGO` and `WASM_BINDGEN` name them where they aren't on the path.
- **iroh 1.6.0**, with its default features off and `tls-ring` on, and every crate under it at the version
  `Cargo.lock` records (`cargo build --locked`).

The crate is built for size (`opt-level = "z"`, one codegen unit, link-time optimisation), which made it 12% smaller
than `"s"` and moved bytes as fast in the one comparison made. `wasm-opt` isn't run.

## What it costs

Measured with the mesh's own client in the page, headless, with the page, the host and (where it was ours) the
relay on one computer. Chromium 157 ran on a home computer whose round trips to iroh's public relays are long,
Chrome 158 on CI's runner. Three or four runs in Chromium 157; three in Chrome 158, of which one was read whole,
so a single number in that column is that run's; and one run through the public relays. These are sizes of
things, not benchmarks.

| What a page downloads | Bytes | Compressed |
|---|---|---|
| The WebAssembly | 2,014,899 built on that computer, 1,986,305 on CI's | 811 and 820 KiB gzipped, 654 and 653 KiB with Brotli |
| Its JavaScript | 54,889 | Not measured |
| The client, the endpoint and the rules, as the proof bundles them | 181,581 | 103,634 minified, and 33,332 minified and gzipped |

The proof serves none of it compressed or minified. What the web client's own bundle adds or shares wasn't looked at.

| | Relay on the same computer, Chromium 157 | The same, Chrome 158 on CI | iroh's public relays, one run |
|---|---|---|---|
| Loading and compiling the WebAssembly | 17 to 18 ms | 27 ms | 14 ms |
| Opening the key, the storage and the endpoint | 29 to 44 ms the first time, 2 to 4 after | 180 ms | 32 ms |
| Reaching a relay | 203 to 226 ms | 222 ms | 2.1 s |
| Connecting to the host, proving the key, first answer | 45 to 51 ms | 33 to 90 ms | 4.1 s |
| First answer, from when the page began to load | 0.34 to 0.38 s | 0.48 to 0.96 s | 6.3 s |
| A ping after that, median of twenty | 1.8 to 2.5 ms | 1 to 2.3 ms | 0.59 s |
| Enrolling, then fetching the person's log and workspaces | 64 to 66 ms | Not read | 6.1 s |
| A sync with its hosts | 29 to 43 ms | Not read | 2.4 s, and 6.0 s when opened again |
| Listing a workspace's hosts and their sessions | 7 to 18 ms | Not read | 0.6 s |
| A change the host made reaching the page | 22 to 49 ms | 24 to 82 ms | 2.8 s |
| Moving bytes, host's binding to the page and back | 8 MiB at 19 to 22 MiB/s, and 8 to 9 MiB/s | 8 MiB at 26 MiB/s, and 15 MiB/s | 1 MiB at 0.1 MiB/s each way |

- **Proving the key costs a round trip a connection**, and the signature itself 0.04 ms. Through the relay on the
  same computer the whole of connecting, proving and a first answer took 45 to 51 ms, against the 33 to 38 ms part
  5b measured for connecting alone, with another client, so the two aren't one measurement.
- **Through the public relays every request costs a round trip to a relay and back**, twice where the two ends use
  different relays: what is one request to a host was six tenths of a second there, and enrolling, which is several
  requests, six seconds. One run from one computer far from the relays; a computer nearer one will see less, and
  [the mesh's own measurements](mesh.md#what-was-measured) are what is known about that.
- **Over a real link the download dominates.** Part 5b served its page through a tunnel to that computer: the
  WebAssembly took 6.7 seconds to arrive, and the first answer came 13 seconds after the page began to load, of
  which 3.6 were iroh's. Not measured again.
- **On one computer the browser isn't the slow end.** Two endpoints in one page, sharing its one thread, moved
  4.7 to 6.6 MiB/s each way through the relay; the host's binding, which takes bytes as arrays of numbers, sent at
  19 to 22 MiB/s and received at 8 to 9.
- **It runs on the page's own thread.** All of iroh, its encryption included, runs where the page draws, and now
  the client, its syncing and the judging of logs do too. Nothing here moved any of it to a worker.
- **The rules are cheap.** Signing with Ed25519 takes 0.04 ms and verifying 0.05 to 0.06 ms in Chromium; signing
  an operation whole (parsing, hashing, signing and checking it) 0.14 to 0.23 ms; judging the person's log and one
  workspace's, seven operations between them, 3 to 6 ms.
- **A host holds a connection for each open page**, as for each open app
  ([what it costs a host](mesh-apps.md#where-it-is-reached)), and its proof with it. What a page that stays open
  costs its computer wasn't measured.

## Relays a browser can use

A browser opens no UDP socket, so each of its paths is a WebSocket to a relay.

- **A page served over HTTPS needs a relay with a certificate browsers already trust.** That is decision 10's
  reading, and it held: a page served from an `https://` address reached iroh's public relays and through them the
  host.
- **A certificate one makes oneself serves nobody.** iroh's relay was started with one, for `localhost`. Chromium
  refused it (`ERR_CERT_AUTHORITY_INVALID`), with no question a person could answer, and reached the relay only
  when started with certificate checks off. The host's binding refused it too, and has no setting to trust another
  root. And a relay that has a certificate serves only over TLS: its plain HTTP port answered 404.
- **A relay over plain HTTP works for a page that itself came over plain HTTP from the same computer.** That is how
  the proof runs with no internet: iroh's relay in its development mode on `127.0.0.1`, and the page from
  `http://127.0.0.1`. It is for tests: such a page is nothing a person should be served.
- **The page's policy has to name the relays.** The Pikibun server's page policy allows connections to its own
  origin and nowhere else on the network (`connect-src 'self' blob: data:`). A page that is a peer needs each
  relay twice, as `https://` (iroh times a request to each to choose the nearest) and as `wss://`. iroh writes its
  public relays' names with a final dot, and so must the policy: Chromium blocked the one where the other was
  allowed, either way round. `connect-src 'self' https://*.relay.n0.iroh.link. wss://*.relay.n0.iroh.link.` is
  what the proof's page is served with, beside `script-src 'self' 'wasm-unsafe-eval'`, which the app's page
  already has.
- **A host with no relay can't be reached from a browser**, whatever addresses of its own it has.
- **iroh's public relays are for development**, and limited in rate ([decision 9](mesh.md#decisions)). A team whose
  members use browsers sets up a relay with a real certificate.

## The rules in a browser

The logs' rules (`mesh-log.ts`, `log-rules.ts`, `user-log.ts` and `workspace-log.ts` in `packages/shared`) had only
run in Node.js. In Chromium, all 28 tests of `tests/user-log.test.ts` and `tests/workspace-log.test.ts` pass, the
files themselves and not a copy: signing and verifying, strict parsing, what a browser's key counts for, and the 300
random logs of each kind, judged reversed and shuffled. Since [a browser's limits](#what-else-limits-a-browsers-key-proposed)
were added to them they took 3.6 and 4.0 seconds in Chromium 157 and 2.8 in Chrome 158 on CI's runner; part 5b's
26 took 3.4 to 4.0, and 6.9 to 7.2 in Firefox. The proof bundles the two files with small stand-ins for
`node:test` and `node:assert` (`proof/shims`) and runs them in the page.

**A browser without Ed25519 in WebCrypto** (Chrome before 137, Firefox before 129, Safari before 17) can't be a
peer, and nothing falls back for it: an Ed25519 written in JavaScript would hold the key where any script reads it,
which is what decision 10 rules out. What such a browser does was tried by taking Ed25519 out of Chromium's
WebCrypto, not on an old browser:

- `ed25519Supported()` answers no, and `BrowserDevice.open()` fails with a message that says which browsers can.
  The app is to ask first and say so.
- Left unasked, every operation is refused as `Invalid signature`: the rules treat a signature they can't check as
  a bad one. That is safe and says the wrong thing, which is why the app asks first.

## The key that can't be exported

iroh needs its endpoint's secret key as 32 bytes. A key that can't be exported has no bytes to give. So a browser
has two keys:

| | The device key | The connection key |
|---|---|---|
| What it is | Ed25519 in WebCrypto, made with `extractable: false` | 32 random bytes |
| Where it is | IndexedDB of the page's origin, as a `CryptoKey` | The page's memory, and iroh's inside it |
| How long it lasts | Until its enrolment ends or it is removed, or the browser drops the origin's storage | One page load |
| What it does | Signs: operations in the logs, and that a connection key is its own | Is the endpoint's key: iroh proves it to the other side |
| What the person's log knows | It is the `browser` device | Nothing |

### What the device key signs

Two kinds of thing, told apart by their first line, so that one can never be passed off as the other:

- **An operation**, as every device does: `pikibun log v1`, then the operation ([Operations](mesh-log.md#operations)).
- **A connection statement**: `pikibun connection v1`, a line feed, then the canonical JSON of

  ```json
  { "connection": "<the connection key>", "device": "<the device key>", "host": "<the host's device key>", "nonce": "<the host's nonce>" }
  ```

  with keys as hosts write them (base64url, 43 characters) and a nonce of 22 to 64 letters, digits, `-` and `_`.
  The page checks all four before it signs, so a host can't have it sign anything else.

### A nonce from the host, not a time (proposed)

Decision 10 has the device key sign "a short-lived connection key at each page load": one signature, carrying a
time after which hosts stop taking it. This note proposes another form of the same thing, for the owner to
confirm: **the device key signs once for each connection, over a nonce the host chose.** The reason is what a time
is worth.

Whoever can run script in the page can use the device key while the page is open; that is decision 10's own
limit, and nothing removes it. With a signed time, such a script signs a statement for every hour of the coming
week in one go, sends them away with the connection key, which is bytes, and is the browser from anywhere until
the enrolment ends, with the page long closed. Nothing a host can check tells those statements from honest ones.
With a nonce the host chose a moment ago, nothing can be signed ahead: each connection needs the page, open, to
sign for it.

| | A signed time | A nonce from the host |
|---|---|---|
| Signatures | One a page load | One a connection, and one each time it is renewed |
| Round trips before the first request | None more | One more (two requests, both small) |
| Clocks | The browser's must agree with each host's | None: the host measures its own fifteen minutes |
| A script that ran in the page once | Acts as the browser until the enrolment ends | Acts as the browser while the page stays open, and at most fifteen minutes after |

The round trip was measured in part 5b, against a stand-in for a host: 4 to 6 ms through a relay on the same
computer, 1.0 to 1.4 s through two distant public relays, once for each host a page connects to. Against a host
it is in [what connecting costs](#what-it-costs), not apart.

### How long it lasts (proposed)

- **A connection key: one page load.** It is never stored.
- **A proof: one connection to one host, for fifteen minutes by that host's clock**, counted from when the host made
  the nonce. A page that is still open proves again before then, with a new nonce on the same connection, and
  nothing is interrupted: after ten minutes by a timer, and before any request it sends later than that. Fifteen
  minutes is what an abandoned or stolen proof is worth; proving again costs one round trip, so it could be
  shorter.
- **The device key**: as its enrolment says, seven days as hosts give it today.

### What a host accepts

Built, and **proposed** as a whole: part 5b's note put it to the owner, and no note records an answer. The
messages are in `packages/shared/src/mesh.ts`, the statement and its check in `mesh-proof.ts`, and both sides of
the exchange in the endpoint every peer shares (`mesh-endpoint.ts`), so an app that shows a browser a code takes
its proof as a host does. Where what is built differs from what part 5b proposed, the item says so.

1. **Two requests more**, each one message either way like `ping`:

   | Request | Answer |
   |---|---|
   | `{ "type": "challenge" }` | `{ "type": "challenge", "nonce": "…" }`: at least 16 random bytes, made for this connection |
   | `{ "type": "device", "device": "…", "signature": "…" }` | `{ "type": "ok" }`, or an error with status 403 |

2. **For `challenge`**, the host keeps the nonce and when it made it, with the connection: one at a time, a new one
   replacing the last. Anybody who connected may ask; a stranger gets a nonce and nothing else, and it costs the
   host a few bytes for as long as the connection lasts. Differs: a peer asks only on a connection it opened. On
   one the host dialled, both requests are refused, so a key is proven only towards the side that was dialled.
3. **For `device`**, the host takes the connection's nonce away, whatever comes next, and accepts only if all of
   this holds: there was one; it is at most 60 seconds old; and the signature is the named device's over the
   statement made of **the key iroh proved for this connection**, the named device, **the host's own device key**
   and that nonce. The connection key is never taken from the message: it is the one thing iroh vouches for.
   Added: a connection that proved one device takes no proof of another, for as long as it lasts.
4. **From then on, on that connection only**, the asking device is the named one and not the key iroh proved: for
   `enrol`, for the logs' requests and for sessions alike. Until fifteen minutes after the nonce was made. Differs:
   the connection isn't then its own key's again. Whatever it asks but a `ping`, a `challenge` and a `device` is
   answered 401, which tells the asker to prove again: the endpoint can't tell which requests need a device. A
   watch is decided again at every look, so one whose proof ran out ends, with 401. The fifteen minutes are counted
   on a clock that runs from when the process started, not on the computer's date; what that clock does while a
   computer sleeps wasn't checked.
5. **Only for browsers** (proposed). With a proof in force a host enrols only a `browser`, and answers for a
   device only where the named person's log lists it as one. And it answers for a `browser` device only on a proven
   connection: it gives such a key no workspace's log and no list of workspaces, admits it to none, and answers it
   for no session. A host's or an app's key is its endpoint's and never needs this, so their keys stay what iroh
   alone proves; and no page can skip the design by keeping an exportable key and connecting with it.
6. **The asker's side** (`MeshEndpoint`, where it is given a prover): it asks `challenge` and sends `device` on each
   new connection before anything else, and again when a request is answered 401, after which it asks that request
   once more. It is also to prove again ten minutes after its last proof, by a timer while it holds the
   connection, and before a request it sends later than that; neither ran in a test, where the asker's own clock
   never moved ([Not checked, not built](#not-checked-not-built)). `BrowserDevice.prover()` is that prover. An
   endpoint with a prover accepts no connection.

**A code says what it enrols** (proposed, and new here). An enrolment code is made for a browser
(`pikibun mesh enrol --browser`) or for a host or an app, and enrols nothing else. Without it the asker chose: a
page handed a code could have asked to be enrolled as an app, with a key it kept as it liked and no end to its
time. A code is taken away before what it enrols is looked at, as [a code is before a host acts](mesh-hosts.md#codes):
so a browser's code that a host or an app tries is used up by the refusal, and by the same path a host's or an
app's code that a browser tries. Only asking to be enrolled as a browser on a connection that proved no key, or as
anything else on one that did, is refused with the code left.

Enrolment needs nothing more. A new browser makes its device key, connects with a connection key to the host in
the code, proves the device key, and sends `enrol` with the code's secret: the host signs the enrolment of the
device it was just shown proof of, where for a host and an app it signs the key iroh saw.

### A browser isn't dialled (proposed)

Built. A browser's endpoint has another key at every page load, so there is nothing for it to sign as where it is
reached, and it signs no address; a person's log lists none for it whatever it signs
([A person's log](mesh-log.md#a-persons-log)). Its endpoint accepts no connection: a peer that dials the key and
relay it connects with is turned away. It shows no code, an invitation to a workspace included, since a code is
answered by whoever dials the device that showed it; inviting someone takes one of the person's other devices.

What a host has for a browser goes on the connection the browser opened, or waits until the browser asks:

- A host that a browser tells of a change fetches it on that connection, and takes no address from the request.
- A host tells a browser of a change in a log the browser asked it for on that connection, for as long as the
  connection lasts and its proof holds ([how a device hears of changes](mesh-apps.md#where-it-is-reached)).

Part 5b had checked that a browser can be dialled, with its device key as its endpoint's. That no longer happens,
and the proof now checks the reverse.

### What whoever serves the page can do

"The page" is every script that runs in its origin: what the origin serves, and anything injected into it.

- **While a page of that origin is open in the browser: everything the device key can sign.** Proofs for the
  page's own connections, and for connections made elsewhere: another computer connects to a host with a key of
  its own, the script has the device key sign that connection's statement, and that computer is the browser for
  fifteen minutes, and for as long after as the script keeps signing. And operations in the person's and
  workspaces' logs. Those don't lapse: an operation is signed for good, and is undone only by removing the browser
  with a removal that doesn't keep it ([Devices in a workspace](mesh-log.md#devices-in-a-workspace)).
- **Once no page of that origin is open: nothing new.** The key can't be taken along. The proofs already given
  run out within fifteen minutes.
- **It can't read the key.** Chromium and Firefox refused to export it in every format (`pkcs8`, `jwk`, `raw`),
  before and after it was stored and read back.

**A key belongs to an origin**: the project's site and a page a team serves from its own host are two origins
with a key each, and a person enrols each.

**With a signed build kept** ([signed web builds](mesh-web-signed.md), built): once a browser has taken a web build
the release signed, a service worker serves the page and every file of the app from what it checked, and refuses
an unsigned, otherwise signed or older build, so what the origin serves later doesn't run. What is left to the origin
is what a browser doesn't let a worker stop:

- **The first visit**, and any after the origin's storage was cleared or dropped: the page is trusted as served.
- **A reload that ignores the cache** bypasses the worker (measured in Chromium 157).
- **Replacing the worker.** The browser fetches `sw.js` itself, past the kept worker, and runs another script there
  at once; in the proof that script read, used and copied the device key 15 to 23 ms after the browser fetched it. The page
  the kept worker served then blocks, signs nothing more, and tells its person to remove the browser from another of
  their devices. It can't take back what the new worker signed, and from the next load the origin's page is served
  again, which says nothing. So the first bullet above still holds from then on, for as long as a page of the origin
  or its worker runs, until the browser is removed.
- **Pages of the origin outside the build** (`/api/…`, `/console`) open sandboxed, in an origin of their own,
  without the key.

### What else limits a browser's key (proposed)

Decision 10 limits a browser's key in what it may do, and until this part only its time did
([what the owner confirmed](mesh-sessions.md#what-the-owner-confirmed), 6). What the page's script can sign says
where the limits belong. The first two are built, in the rules of the logs, and are **proposed**; the third, on the
person's own hosts, the owner decided (#750, from finding 108 of the architecture review #654), and what it allows of
a person's private preferences too (#794); the fourth is how hosts read two settings of a person's log (#773):

- **In a workspace's log, a browser's signature counts for less than its person's role.** Before, it counted for
  all of it: a script in an owner's page could remove every admin, or hand the workspace over, in operations that
  outlast the page. Now an operation a browser signed is judged as an admin's at most, whatever its person is
  ([how](mesh-log.md#devices-in-a-workspace)). So from a browser nothing counts that appoints, changes or removes
  an owner or an admin, or sets a reserved key, and a browser names no successor. An owner or an admin doesn't step
  down or leave from a browser either: the operation is kept and does nothing while they hold that role. And of
  two changes made without knowledge of each other, a browser's stands as an admin's would, below any owner's own
  device. What is left, a member added, changed or removed, a name and a setting, is what an admin or an owner
  undoes. In a session a browser still does whatever its person may.
- **A browser's time ends in the log too.** Its enrolment's time is acted on by hosts' clocks, for requests; the
  rules read none, so an operation the key signs counts whenever it is signed. Now a host removes it once its time
  is up, when that host syncs, keeping what the host had seen of it, as for any removed device
  ([Devices in a workspace](mesh-log.md#devices-in-a-workspace)): the first of the person's hosts in their log's
  order at once, the next an hour later, and so on, then their apps while open. Part 5b proposed that the device
  which enrolled it does; that device may be an app that is closed, or gone. What it doesn't close: between its
  time and its removal, what the browser signs still counts; a person none of whose devices runs has nobody to
  remove it; and the rules can't tell a removal that was due from any other, which changes nothing, since a full
  device removes a browser whenever it likes.
- **Of its person's own hosts, a browser asks only for what the web app needs to read and use them and their
  sessions.** Before, a host checked that the key was enrolled, within its time and proven on the connection, and
  then answered every `own` request ([From a person's devices](mesh-credentials.md#from-a-persons-devices)): a
  script in the page could list and add credentials, bring in former sessions, sign the host in to an account or
  change its settings, though a browser is the least protected of a person's devices. Now each action is said to be
  a browser's or not in one place, `browserOwnActions` in `packages/shared/src/mesh.ts`, and a host refuses a
  browser's key any other with a 403 that names the action and says to use the app or one of the person's hosts,
  before it reads the request's body (`apps/runner/src/mesh/own.ts`). A test fails when an action is added there
  without being said to be one or the other.

  | A browser asks for | Actions |
  |---|---|
  | Its person's hosts, to start sessions on them | `host`, `host-directories` |
  | Its sessions' backups, kept on its person's hosts and handed between them | `backups`, `backup-take`, `backup-hand`, `backup-remove` |
  | Its notifications and its person's private preferences, all of them | `notify-config`, `notify-preferences`, `notify-subscribe`, `notify-unsubscribe`, `notify-test`, `preferences` |

  **A browser sets all of its person's private preferences**, as the owner decided on #794, the three that hosts
  act on included: the environment of the person's sessions, their own instructions, and the host settings their
  hosts follow ([which ones](mesh-preferences.md#which-ones)). That is the trade: a script in the page can set, on
  every host of its person, what each later session of theirs starts with and how those hosts are set up, and
  what it sets outlasts its key, staying after the browser is removed or its time is up until a device sets
  another. What a host still holds a browser to: it takes from a browser only the entries the browser set itself,
  named by its own key, and from any device no entry dated more than five minutes ahead of its own clock
  ([how they travel](mesh-preferences.md#how-they-travel)).

  Everything else is refused: credentials and signing in to GitHub (`credentials`, `credential-*`,
  `credentials-sync`, `github-device*`), model keys (`model-keys`, `model-key-*`, `model-keys-sync`,
  [model keys](mesh-model-keys.md)), MCP servers and document accounts, which keep what they signed in with
  (`mcp*`, `source*`), claims (`claim-github`, `claims-check`), bundles (`bundle-put`), the person's library of skills and plugins (`library*`), their workspace templates (`template*`), the host's settings
  (`host-config`, `host-model`, `host-grant`, `host-grant-remove`, `host-extension`, `host-storage`), accounts
  (`account`, `account-backup`), former sessions (`former-sessions`, `former-bring`), what agents did on a host
  (`agent-activity`, read from its ledger, which names sessions of every workspace on it), and the backup keys that open
  the session backups a host saved in a folder or a bucket (`backup-keys`, and `backup-keys-sync` between hosts): a script in the page that had one would
  read those backups straight from the folder or the bucket, with no host asked again ([why they go into a person's
  backup](mesh-e2ee.md#where-it-isnt-worst-first)); a backup of the person made in a browser holds none. The web app
  leaves out the screens and controls that need a refused action, or shows them disabled, with the reason and
  **Get the app** (#774, `NotInBrowser` in `apps/nsh/src/components/NotInBrowser.tsx`): the person's accounts,
  tokens, model keys, MCP servers and document accounts, their library and templates, a backup kept in their
  account, a host's configuration, models, host command access and extensions, adding repositories or documents
  with their own accounts, former sessions, and what agents did on a host. Each screen asks one check, `ownAvailable(kind, feature)` in
  `packages/client/src/own-availability.ts`, which answers `true` or `{ reason }` from `browserRefusals`, a list
  of features each naming the actions it needs, read against `browserOwnActions`. The app's door asks the same
  list before it asks a host (`askAvailable` in `ownAsk`, in `packages/client/src/mesh-api.ts`), so what a browser
  isn't answered isn't asked, and a list that needs it, such as the MCP servers or the document accounts, fails
  with that reason rather than coming out empty; members' GitHub names aren't checked (`claims-check`). A test
  fails when an action a browser is refused isn't named by a feature. Before, the web app showed those screens
  and said what the host answered, and some lists came out empty with no reason. The decision lets the person allow a
  browser more by a setting of their log, and leaves it for later where there is none: there is none yet. It would
  be a reserved key of the person's log (`reserved.`), which only a full device signs, read by the host beside the
  list. In a session a browser still does whatever its person may.
- **A browser's key trusts no host with its person's tokens, and lets no other member's host serve them.** Which
  of a person's hosts keep their Git tokens and model keys is `trusted.<host>` in their log
  ([the hosts a person trusts](mesh-credentials.md#the-hosts-a-person-trusts)), and which other members' hosts
  their own tokens serve is `served.<host>` ([a call through another host](mesh-credentials.md#a-call-through-another-host)).
  In a person's log a browser signs settings as any device does, `reserved.` ones aside, and that log can't move
  to other rules, as it has no successor (#757): so the rules still count a browser's write of either. Instead the
  log's state records, for each `trusted.` and `served.` key, every write that counts, with the device that signed
  it and whether that device was a browser where it signed (`trustWrites`, as a workspace's log records `peers.`),
  and hosts and apps read the latest write of a full device and none of a browser's (`trustedHosts`, `servesOn` and
  `servedHosts` in `packages/shared/src/mesh-trust.ts`). So trust comes from an app, a host or the recovery key
  only, a browser's write after one changes nothing, and a host only a browser trusted is sent no token and no
  model key, which follow the same setting since #782. Nor is it untrusted: it keeps what other hosts gave it
  until a full device untrusts it (#823, [why](mesh-credentials.md#the-hosts-a-person-trusts)). A key enrolled again as a full device is still a browser in
  what it wrote as one. In a browser the app's door refuses to write either (`MeshClient.trustHost` and
  `serveOn`), and the web app shows both toggles disabled, with where to set them. A setting a browser wrote
  before #773, whose latest value is `true` but which no full device's write confirms, is listed apart
  (`trustedFromBrowserOnly` and `servedFromBrowserOnly`, `browserOnly` in `/api/trusted-hosts`,
  `/api/served-hosts` and the hosts of `/api/git/accounts` and `/api/me/model-keys`): the app shows such a host as
  trusted only from a browser, with **Confirm**, which writes the setting again as the app, and a browser says to
  confirm it from the app or a host (#835, [why one press](security-rationale.md#the-logs-of-the-mesh)). Once a person's log can move
  to new rules, those are to make both settings a full device's in the rules themselves.

A workspace's judgement learns what a device is from its person's log: an enrolled key is what its enrolment says,
and a removed one what its last enrolment that stands said. So a browser's key that is removed and then enrolled
again as a host or an app is a full device in all it ever signed, what its removal dropped included
([why a removal isn't final](mesh-log.md#what-it-doesnt-protect-against)). That is why a browser that was removed,
or whose time is up, is to forget its key and make another before it is enrolled again; `forget()` does that, and
nothing calls it for the page.

### The browser's half

`BrowserDevice.open()` finds the origin's device key in IndexedDB (database `pikibun-mesh`), or makes one. It takes a
stored key only if it is a private Ed25519 key that can't be exported and signs what its recorded public key
verifies. Two tabs that start at once are to make one key between them: each makes a candidate, and the first to
write wins.

| | |
|---|---|
| `signingKey` | What `signOperation` takes: the client signs its operations with it |
| `prove(challenge)` | Signs a connection statement, after checking its four parts |
| `prover()` | The device's public key with what signs for it and `prove`, as the client and its endpoint take them ([what a host accepts](#what-a-host-accepts), 6) |
| `forget()` | Deletes the device key, which ends the device on this side; removing it from the person's log is another device's to do, or a host's once its time is up |

`openBrowserPeer` gives the client that prover and nothing secret. The client signs its operations through it,
has its endpoint prove with it, and makes the endpoint's key itself, 32 random bytes at each opening, which it
never keeps. It refuses to open as a `browser` without a prover, and refuses a prover for any other kind of device
or beside a secret key: so no `browser` runs on a key handed over as bytes, and what part 5b's `connectionSecret()`
made for a page to pass along is gone.

## What a browser keeps

Everything is in one IndexedDB database of the page's origin, `pikibun-mesh`, behind the two interfaces a device
keeps things through ([what a platform supplies of storage](mesh-apps.md#what-a-platform-supplies-of-storage)):

| Store | What it holds |
|---|---|
| `keys` | The device key, as part 5b made it |
| `operations` | Each operation's text, by its log and its ID |
| `logs` | For each log, a mark made at random when the log was first kept, and how many operations it holds: the two are its stamp, so a log that was forgotten and is kept again has another |
| `kept` | A device's few things by name. A browser has one, whose device it is, and a second once its person chose between two successors of a workspace. It keeps no key there, no recovery code and no code it showed, since it has none |

- **It is made for two pages to share.** An operation is kept, and its log's stamp moved, in one transaction; making
  a kept thing only where there is none, and taking one away, each decide inside one transaction. Two connections
  in one page were tried, two pages weren't ([What was checked](#what-was-checked)).
- **The database had one store in part 5b**, and is now at its second form. A key the first form kept is found
  again. Opening it waits while another page still holds the first form, and gives up after five seconds, a
  number that was chosen and not measured. Before, it failed at once. One run of the proof in eight failed with
  that failure's message, very likely for this: nothing else says it, but the run wasn't caught at it.
- **`clear()` empties all but the key**, and the client's `forget()` then deletes the key.
- **Nothing here limits how much a browser keeps**, beyond what [a log may hold](mesh-log.md#what-it-doesnt-protect-against),
  and a browser may drop all of it ([What it doesn't protect against](#what-it-doesnt-protect-against)).

## What it changed for the other parts

This part changes two things that every peer shares, and other parts of the branch were built on what they
replace. Both are still proposals; what stood on the old ones was mended to the new.

- **An app signs no address, and a person's log lists one for hosts only**
  ([who signs where they are reached](mesh-apps.md#where-it-is-reached), proposed).
  - Native Shell's proof (part 5c) had the mesh's own client sign where its device is reached, and its driver
    expected the host's log to list an address for each app. It now signs a setting of its person, and checks that
    the log lists no address for an app (`apps/nsh-mesh/src/proof.ts`, `shared-proof.ts`, `scripts/mesh-native.ts`).
  - The app's door waited, in one test, for an enrolled app to sign where it is reached. The wait is gone, and a
    device's `reached` (`packages/client/src/mesh-api.ts`) is true for an app and a browser, which are reached on
    the connections they open, and for a host whose address its person's log lists.
  - The door asked for an enrolment code without saying what it enrols. It now says a browser where the app asks
    for one ([a code says what it enrols](#what-a-host-accepts)).
  - The app's page kept a key its script could read, which a host no longer takes from a browser. The page is now
    [the browser's peer as it is](mesh-app-screens.md#the-web-build).
- **A peer is asked on a connection it opened, in preference to a new dial**
  ([which connection carries a request](mesh-apps.md#which-connection-carries-a-request), proposed). It is how a
  host reaches a browser at all, and how it tells a device that signed no address. It is applied to every peer, so
  every implementation has to answer streams on a connection whichever side opened it. Part 5c's hand-written client
  (`apps/nsh-mesh/src/client.ts`) answered only on connections it accepted, and now answers on the ones it dialled
  too, as the mesh's own client does.

Seen after the mending: Native Shell's proof passes in its workflow on Linux and on Windows, in an iPhone simulator
and through a relay; the door's tests pass on Linux; and the app's page is the web build's check in CI's
`mesh-wasm` job ([how it was checked](mesh-app-screens.md#how-it-was-checked)).

## What it doesn't protect against

- **Whoever serves the page**, as above, and anyone who can inject script into it: on a first visit, and, once a
  signed build is kept, by replacing its service worker, which the page then reports
  ([signed web builds](mesh-web-signed.md#what-it-protects-against-and-what-it-doesnt)).
- **Whoever reads the browser's files on the computer.** WebCrypto keeps a key from scripts. It promises nothing
  about the profile directory, where the key is kept.
- **A relay learns who talks to whom**, as for hosts, and learns it of every browser, since a browser has no
  other path.
- **A lost key is a lost device.** Browsers drop storage: Safari after seven days without a visit, any browser when
  its user clears a site's data, a private window when it closes. The device is then enrolled again as a new one,
  and the old one stays in the log until it expires or is removed.

## What was checked

Two things check it: a proof in a real browser, and tests in Node.js of what a browser's side shares with every
peer.

### The proof

`node --import tsx packages/mesh-wasm/proof/run.ts` starts a host as `pikibun connect` does (`HostMesh`, with
iroh's Node.js binding and sessions on the deterministic test model), founds a workspace, serves four pages with
the policy above, drives a headless Chrome or Chromium through its debugging port, and fails unless every step
below held. `--relay default` uses iroh's public relays, `--relay local` starts iroh's relay on the computer
(`cargo install iroh-relay --version 1.6.0 --features server --locked`), `--skip-rules` leaves the logs' tests
out, and `--keep` only serves, for a browser one opens oneself. The script starts the browser with no proxy,
unless told `--system-proxy`: Chromium takes a proxy from the environment, and through one that lets no relay
through, a page never reaches one.

- **A peer, through the mesh's client** (`proof/page.ts`, which calls `openBrowserPeer` and then only `MeshClient`).
  Everything under [What works](#what-works), in three loads of one page, each claim checked from the host's side
  too:
  - *Enrolled.* The host's endpoint lists the page's connection as proven, for the page's device key. The host's
    own copy of its person's log lists that key as a browser, with the time the page read, with no address, and
    doesn't list the connection key. The session the page started is the one the host keeps, and the file the
    page's message asked for is in that session's directory. The page's person is the workspace's owner, and from
    the page appointed no admin, set no reserved key, handed nothing over and showed no code, for an invitation or
    an enrolment. A name the page signed reached the host; the host then signed another, and the page had it
    without asking. And a peer that dialled the page by its key and relay was turned away.
  - *Opened again.* The same device key, another connection key, the logs still kept, and the session it had
    started answered for.
  - *Its time up.* The host's clock is put eight days on. At its next sync the host removes the browser in its
    person's log; what the browser had signed in the workspace still counts. The page, opened, learns of it from
    the log, is refused by the host for sessions and by its own client for a change, and forgets its key.
- **The transport's contract** (`proof/transport.ts`): the cases of `tests/helpers/mesh-transport-contract.ts`,
  one file that `tests/mesh-transport.test.ts` runs over iroh's Node.js binding and this page runs over the
  WebAssembly, between two endpoints of the page through the relay. An endpoint's key is the public half of the 32
  bytes it was given, as WebCrypto derives it, so a device key means the same to iroh and to the logs. A
  connection is dialled by key and relay alone, tells each side the other's key, and says when it closed. 200,000
  bytes arrive whole and in order, then the end, again and again; each side writes its own half; a reset, a stop
  and a closed connection each end what waited on them. An endpoint turns a connection away, finishes no handshake
  of another protocol, and has no next connection once it is closed. The mesh's endpoint, over it, answers at
  most sixteen of a connection's streams at once. And an endpoint that says how many streams a peer may hold
  keeps the peer from opening one more: that case **failed once**
  ([Not checked, not built](#not-checked-not-built)). One thing the contract allows for a relay: a dial that is
  turned away, or is of another protocol, can arrive a second time before its dialler gives up, so whoever accepts
  sees it twice.
- **The transport against the binding**, and what only a browser refuses. A stream learns that its peer stopped
  reading (0 to 2 ms through the relay on the same computer), and a write after that fails. A read that waits, on
  a stream nobody writes to, is given up by a stop within a millisecond. A write that waits, because nobody read
  the 1,216 KiB before it, is given up by a reset as fast. A read fails when the peer resets. An endpoint refuses
  `"none"` for relays, a `bind`, a key that isn't 32 bytes, and a plain relay from an HTTPS page.
- **The keys** (`proof/keys.ts`). The page makes a device key; exporting it is refused; the page is loaded again
  and finds the same key, still not exportable. An operation it signs is verified in Node.js. A proof it signs is
  verified in Node.js, and refused for another connection, host, nonce or device, with a field more, and with a
  nonce too short.
- **Its storage.** Six openings at once make one key (in one page, not in several tabs). A stored key that can be
  exported, and one that isn't its record's, are each replaced by a new one. A key the database's first form kept
  is found by the second. An opening that finds the database held at its first form waits, has all four stores
  once it is let go, and past its wait says who holds it. And IndexedDB keeps logs and a device's few things as
  files and memory do: the cases of `tests/helpers/mesh-storage-contract.ts`, one file that
  `tests/mesh-client.test.ts` runs over memory and files and this page over IndexedDB, with two connections of one
  page writing forty operations to a log at once.
- **The rules**, and a browser without Ed25519, as [above](#the-rules-in-a-browser).

CI's `mesh-wasm` job builds the crate with the pinned toolchain and runs the proof with `--relay local` in the
runner's Chrome, so it needs no relay on the internet. It runs for a pull request that changes the package, the
shared code, the mesh's client, the host's mesh, the two test files or the helpers they share, and for everything
that isn't a pull request. With what cargo had built kept, it takes a minute and a half to two minutes. It ran to
its end three times with this proof, in Chrome 158: it passed twice and failed once, at the stream limit. Through
iroh's public relays the proof was run by hand, once, without the logs' tests.

### The tests

These run in Node.js, over iroh's Node.js binding on one computer with no relay, where the endpoint, the client and
the rules are the code a page runs:

- **The statement and its check** (`tests/mesh-browser.test.ts`): parsed strictly, and never an operation.
- **A host's half**: a nonce is the host's, is good once and for sixty seconds; a proof for another connection,
  host, nonce or device is refused; a connection proves one device; a proven connection is its device's until
  fifteen minutes on by the host's clock, which the test moves, and then is answered 401 for all but a ping and a
  new proof; the asker proves again on a 401 and asks once more; a watch ends when its proof ran out, and the
  browser's client picks the view up again; a browser's key is answered only on a connection that proved it, and
  an app's key isn't answered on one that did; an endpoint with a prover accepts no connection; and a nonce is
  refused on a connection its answerer dialled, by the line that refuses a proof there, which no test sends.
- **Codes**: `pikibun mesh enrol --browser`, through a running host, shows a code that enrols a browser and
  nothing else, and without it one that enrols no browser; either is used up by the wrong asker.
- **A browser's limits in the logs** (`tests/workspace-log.test.ts`, `tests/user-log.test.ts`): each change a
  browser's key doesn't make, that the same change from the person's host counts, how a browser's change ranks
  against others made at once, and what a removed browser's key counts for, enrolled again as a browser and as a
  full device. The random logs carry browsers: in every one of them no browser's operation changes an owner or an
  admin, hands over or sets a reserved key, in any order of arrival.
- **What a browser sets of its person's** (`tests/mesh-browser.test.ts`, `tests/user-log.test.ts`,
  `tests/mesh-preferences.test.ts`): a host only a browser trusted is sent no token and no model key and is
  refused a sync of either, an app's trust passes both, and a browser's write after it changes nothing; the
  person's log records who wrote each `trusted.` and `served.` key, and neither trusts nor serves from a browser's
  write, even once its key is enrolled again as a full device; the app's door refuses both in a browser. A browser
  sets every private preference, the three hosts act on included, while a host leaves out what it sends in
  another device's name and what is dated far ahead. In the web app (`apps/nsh/tests/settings.test.tsx`), a
  browser is shown both toggles disabled, with where to set them. A setting only a browser wrote is listed apart
  by the log's state and the app's door, the app confirms it in one press under Accounts, a host's Access tab and
  Shared with you, and a browser says to confirm it elsewhere, with what to do after cli-v0.66.0.
- **What a browser isn't answered** (`tests/mesh-browser.test.ts`, `apps/nsh/tests/settings.test.tsx`): every
  action a browser's key is refused is named by a feature of `browserRefusals`, whose reason each screen and the
  door give; the door asks a host for none of them and fails each list that needs one with its reason; and the
  web app shows Accounts, the library, templates, a backup kept in an account, a host's models, configuration and
  extensions disabled or left out, with **Get the app**, asking the hosts for none of it.
- **A browser's time**: a host removes one whose time is up, once, keeping what it had seen, and the browser
  learns of it when it next syncs; of two hosts of one person the second leaves the first an hour, and removes
  the browser itself an hour on where the first is away, by clocks the test moves.
- **Who signs where they are reached, and how the others hear** (`tests/mesh-client.test.ts`,
  `tests/mesh-browser.test.ts`, `tests/user-log.test.ts`): an app and a browser are listed with no address,
  whatever they sign; a host tells a device connected to it of a change, and passes on what it fetched from
  another host, to a device that never connected to that one; what an app signed with no host in reach stays with
  it until it syncs, and then the host fetches it; an open app syncs by itself soon after it is opened and soon
  after it joined a workspace.

The long random tests ran once on the rules as they are here: 3,000 workspaces and 4,000 people of 110 operations,
all passed. Twenty-two checks or steps this part added were then taken out, one at a time, to see a test fail for
each: all did, one only after its test gained an assertion. Part 5b had broken eight things in the proof's
hand-written exchange; that client is gone, and of those eight only the storage's two (a stored key taken though it
could be exported, and though it wasn't its record's) are still what the proof checks as it did. Nothing was
broken to see the proof itself fail, except the wait for a held database, which was forced and fails without the
wait.

On Windows and macOS, CI's `platforms` job runs these tests but those that start a session, which need a POSIX
host with git and bash, and on Windows but one more ([Not checked, not built](#not-checked-not-built)).

### Browsers

Chromium 157 on a developer's computer and Chrome 158 on CI's runner, both headless, are the only browsers the
proof ran in as it is now. Part 5b's proof, whose page was a hand-written client, ran in Firefox 159 as Playwright
ships it, twice, by hand: the transport kept its contract there, the key couldn't be exported and outlived the
page, and that part's 26 tests passed. None of that says the mesh's client runs in Firefox, IndexedDB behind it
included: installing Firefox for this part's proof didn't finish, and it wasn't tried again. Playwright's WebKit
hadn't started on that computer in part 5b, so nothing is known of it.

## Not checked, not built

- **Whether the stream limit holds.** The crate tells iroh how many streams a peer may hold when the endpoint is
  made. In one run on CI, in Chrome 158, a peer held to two opened a third. The same case passed in CI's two other
  runs and in each of more than a dozen on a developer's computer, in Chromium 157, the last of them on the tree as
  it is. The cause isn't known, and nothing was changed for it: so the claim that the limit holds in a browser isn't established. What stands whether it
  does or not: the mesh's endpoint answers at most sixteen of a connection's streams at once, which is its own
  count and passed every time. What a peer could do with more streams than it was let, open and unanswered, wasn't
  looked at.
- **Any browser but Chromium 157 and Chrome 158.** Firefox, Safari and any other WebKit, a phone's browser;
  Safari's seven days in particular. Nothing in CI runs any browser but the runner's Chrome.
- **Two pages at once.** Two tabs of one origin share the device key and the database, and each is a peer with a
  connection key of its own, proving the same device. Six openings and two connections in one page were tried; two
  tabs weren't, nor two tabs syncing and signing at once.
- **A page that stays open.** The proof's page lives a few seconds.
  - The endpoint is to prove again ten minutes after its last proof, by a timer, and before a request it sends
    later than that. No test let ten minutes pass on the asker's clock: every renewal a test saw followed a 401,
    with the host's clock moved. A tab in the background, where browsers slow timers down, would prove late; a
    host tells such a page of no change once its fifteen minutes are over, until the page next asks. That is
    derived, not seen.
  - The client is to check every thirty seconds that it still reaches a host it synced with, and sync if it
    doesn't; to sync soon after its address changes and after it founds a workspace; and to sync again every so
    often. None of those ran in a test. The first sync after opening and the one after joining did.
  - How long a connection nobody uses stays open, a computer that sleeps, a network that changes, and a connection
    held for hours weren't tried.
- **A host's clock while it sleeps.** A host counts a proof's fifteen minutes on a clock that runs from when its
  process started. Where that clock stands still while the computer sleeps, a proof lasts fifteen minutes of the
  host's waking time. Not checked on any system.
- **A host with many pages.** An endpoint accepts sixty-four connections at once, four from one key. The next takes
  the place of the one idle the longest, so the sixty-fifth open app or page is answered, and one left idle is
  dropped and dials again when it next asks; it misses a change told while it was out. Only when all sixty-four
  are busy is the next turned away. A test with a stand-in transport opens sixty-five; no test opened more than a
  few real pages.
- **The public relays, more than once.** One run, without the logs' tests, from one computer, and none with the
  page served over HTTPS, which part 5b did with its own page. A relay of one's own with a real certificate
  wasn't tried: only iroh's public relays were used over TLS.
- **`--keep`**, the proof's mode for a browser one opens oneself, since the page became the mesh's client: it
  compiles and wasn't run.
- **Large answers and many streams** through a relay: the proof moves 8 MiB locally and 1 MiB through the public
  relays, on one stream.
- **A worker.** iroh, the client and the rules run on the page's thread here.
- **Later versions.** iroh 1.6.0 in the browser talks to the binding's 1.2.0. Nothing says the next of either will.
- **The app.** Bundling the WebAssembly and the client into the web client, its page policy, asking a person to
  enrol, asking `ed25519Supported()` first, and calling `forget()` when a browser was removed or its time is up are
  the other half of part 5d. Until something calls `forget()`, a page whose time is up keeps its old key and is
  refused.
