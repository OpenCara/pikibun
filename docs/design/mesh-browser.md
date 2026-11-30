# A browser as a peer of the mesh

Status: part 5b of [step 5](mesh.md#step-5-in-parts) is built, on the branch of [the cut-over](mesh.md#the-cut-over):
iroh for a browser, the browser's half of its keys, and a proof of both in a real browser (`packages/mesh-wasm`).
The first half of part 5d is built on it and **not settled**: the mesh's own client in a page, with its logs in
IndexedDB; the host's half of a browser's key; and what else limits that key. Several of its choices are the owner's
to make and are marked **proposed** where they are described, and two things it changes break what other parts of
the branch were built on ([What it breaks](#what-it-breaks)). [What was checked](#what-was-checked) says how each
claim here was tested, and [Not checked, not built](#not-checked-not-built) what wasn't, which includes one failure
whose cause isn't known.

Decision 10 of [the mesh](mesh.md#decisions) makes a browser a peer with a device key of its own, reached only through
a relay, whose key the page can use but not export. Nobody had tried any of it: iroh publishes no package for a
browser, and all that was known was that iroh's own demonstration page had reached a Node.js endpoint. This note is
what trying it found.

## What works

iroh's Rust crate, at 1.5.0, compiles for a browser as it is, and a page that runs it is a peer of a host that runs
iroh's Node.js binding (@number0/iroh 1.2.0, which hosts use): the two builds of iroh agree. In Chromium 157, through
iroh's public relays and through iroh's relay on the same computer, a page:

- opened an endpoint from 32 bytes of key and reached a relay;
- connected to a host by its address (device key and relay), with the protocol `pikibun/mesh/1`, and was answered a
  ping;
- was enrolled by a code (`pikibun mesh enrol`) as a `browser` device, which the host's person's log then listed with
  the seven days a host gives one;
- fetched that person's log and the workspace's, checked every signature and computed their states with the rules of
  `packages/shared`, the same code a host runs;
- listed the workspace's sessions, started one, listed it, read its view and watched it;
- was dialled by the host, and answered.

The page and the host need not share a relay: in most runs the page chose iroh's relay in the western United States
and the host the one in Europe.

Firefox 159 did all of it as well, in the build Playwright ships and through the relay on the same computer only
([What was checked](#what-was-checked)).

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

Where it differs from the Node.js binding, as `apps/runner/src/mesh/endpoint.ts` uses that:

| | Node.js binding | In a browser |
|---|---|---|
| Bytes | Arrays of numbers | `Uint8Array`, copied into and out of the WebAssembly's memory |
| Relays | iroh's public ones, named ones, or none | iroh's public ones or named ones. `"none"` is refused: without a relay a browser reaches nobody |
| Where it listens | `bind` | Refused: a browser has no socket to bind |
| A peer's own addresses | Dialled, for a direct path | Taken and unused: every path is a relay's |
| Stopping a stream being read | Waits behind the read in flight, up to 15 seconds for a watch | At once: the read in flight is given up (within a millisecond, measured) |
| Resetting a stream being written | Waits behind the write | At once, the same way |
| Stream limits | Only once a connection is accepted | The same call, for the interface's sake; the crate could set them when the endpoint is made |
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
- **iroh 1.5.0**, with its default features off and `tls-ring` on, and every crate under it at the version
  `Cargo.lock` records (`cargo build --locked`).

The crate is built for size (`opt-level = "z"`, one codegen unit, link-time optimisation), which made it 12% smaller
than `"s"` and moved bytes as fast in the one comparison made. `wasm-opt` isn't run.

## What it costs

Measured in Chromium 157, headless, with the page, the host and (where it was ours) the relay on one computer, a
home computer whose round trips to iroh's public relays are long. One to four runs each; these are sizes of things,
not benchmarks.

| | |
|---|---|
| The WebAssembly | 2,015,069 bytes: 811 KiB gzipped, 654 KiB with Brotli |
| Its JavaScript | 53 KiB before compression |
| Loading and compiling it, from the same computer | 15 to 21 ms |
| Opening the endpoint | 11 to 15 ms |

| | iroh's relay on the same computer | iroh's public relays |
|---|---|---|
| Reaching a relay | 216 to 220 ms | 1.7 to 2.1 s |
| Connecting to the host | 33 to 38 ms | 1.4 to 2.1 s |
| First answer, from when the page began to load | 0.31 to 0.33 s | 4.8 to 5.2 s |
| A ping after that, median of twenty | 1.7 to 1.9 ms | 0.34 s with host and page on one relay, 0.58 to 0.60 s on two |
| Enrolling | 17 ms | 0.3 to 0.6 s |
| Fetching and judging the person's log, then the workspace's | 9 ms each | 0.7 to 1.3 s, and 1.0 to 1.8 s |
| The host dialling the page: first answer, then later ones | 6 to 12 ms, then 1 to 2 ms | 1.3 s, then 0.6 s |
| Moving bytes, host's binding to the page and back | 8 MiB at 11 to 20 MiB/s, and 7 to 9 MiB/s | 1 MiB at 0.1 MiB/s each way |

- **Through the public relays every request costs a round trip to a relay and back**, twice where the two ends use
  different relays, so what is one request to a host is a third to two thirds of a second here. A computer nearer a
  relay will see less; [the mesh's own measurements](mesh.md#what-was-measured) are what is known about that.
- **Over a real link the download dominates.** Served through a tunnel to this computer, the WebAssembly took
  6.7 seconds to arrive, and the first answer came 13 seconds after the page began to load, of which 3.6 were iroh's.
- **On one computer the browser isn't the slow end.** Two endpoints in one page, sharing its one thread, moved
  5.6 to 6.1 MiB/s each way through the relay; the host's binding, which takes bytes as arrays of numbers, sent at
  11 to 20 MiB/s and received at 7 to 9.
- **It runs on the page's own thread.** All of iroh, its encryption included, runs where the page draws. Nothing
  here moved it to a worker.
- **The rules are cheap.** Signing with Ed25519 takes 0.03 to 0.04 ms and verifying 0.04 to 0.05 ms in Chromium;
  signing an operation whole (parsing, hashing, signing and checking it) 0.13 to 0.26 ms.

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
run in Node.js. In Chromium, all 26 tests of `tests/user-log.test.ts` and `tests/workspace-log.test.ts` pass, the
files themselves and not a copy: signing and verifying, strict parsing, and the 300 random logs of each kind, judged
reversed and shuffled. They take 3.4 to 4.0 seconds there, and 6.9 to 7.2 in Firefox. The proof bundles the two
files with small stand-ins for `node:test` and `node:assert` (`proof/shims`) and runs them in the page.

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

The round trip was measured: 4 to 6 ms through a relay on the same computer, 1.0 to 1.4 s through two distant
public relays, once for each host a page connects to.

### How long it lasts (proposed)

- **A connection key: one page load.** It is never stored.
- **A proof: one connection to one host, for fifteen minutes by that host's clock**, counted from when the host made
  the nonce. A page that is still open proves again before then, with a new nonce on the same connection, and
  nothing is interrupted. Fifteen minutes is what an abandoned or stolen proof is worth; proving again costs one
  round trip, so it could be shorter.
- **The device key**: as its enrolment says, seven days as hosts give it today.

### What a host accepts

Built, and **proposed** as a whole: the owner has seen it and not answered. The messages are in
`packages/shared/src/mesh.ts`, the statement and its check in `mesh-proof.ts`, and both sides of the exchange in the
endpoint every peer shares (`mesh-endpoint.ts`), so an app that shows a browser a code takes its proof as a host
does. Where what is built differs from what part 5b proposed, the item says so.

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
   once more. It is also to prove again every ten minutes while it holds the connection, by a timer; that timer
   never ran in a test ([Not checked, not built](#not-checked-not-built)). `BrowserDevice.prover()` is that prover.
   An endpoint with a prover accepts no connection.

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

### What else limits a browser's key (proposed)

Decision 10 limits a browser's key in what it may do, and until this part only its time did
([what the owner confirmed](mesh-sessions.md#what-the-owner-confirmed), 6). What the page's script can sign says
where the limits belong. Both of these are built, in the rules of the logs, and both are **proposed**:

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

A workspace's judgement learns what a device is from its person's log: an enrolled key is what its enrolment says,
and a removed one what its last enrolment that stands said. So a browser's key that is removed and then enrolled
again as a host or an app is a full device in all it ever signed, what its removal dropped included
([why a removal isn't final](mesh-log.md#what-it-doesnt-protect-against)). That is why a browser that was removed,
or whose time is up, is to forget its key and make another before it is enrolled again; `forget()` does that, and
nothing calls it for the page.

### The browser's half

`BrowserDevice.open()` finds the origin's device key in IndexedDB (database `pikibun-mesh`), or makes one. It takes a
stored key only if it is a private Ed25519 key that can't be exported and signs what its recorded public key
verifies. Two tabs that start at once make one key between them: each makes a candidate, and the first to write
wins. `prove(challenge)` signs a connection statement, `signingKey` is what `signOperation` takes,
`connectionSecret()` makes a page load's connection key, and `forget()` deletes the device key, which ends the
device on this side; removing it from the person's log is another device's to do.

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

## What it breaks

The first half of part 5d changes two things that every peer shares, and other parts of the branch were built on
what they replace. Neither is settled.

- **An app signs no address, and a person's log lists one for hosts only**
  ([who signs where they are reached](mesh-apps.md#where-it-is-reached), proposed).
  - Native Shell's proof (part 5c) fails where the mesh's own client is to have signed where its device is reached
    (`apps/nsh-mesh/src/shared-proof.ts`), and its driver expects the host's log to list an address for each app
    (`scripts/mesh-native.ts`). Seen in that part's CI, on macOS, and by running its proofs unchanged over iroh's
    Node.js binding.
  - The app's door over the client (the other half of part 5d) fails one of its seven tests, where it waits for an
    enrolled app to sign where it is reached (`tests/mesh-app.test.ts`). With that one wait taken out, in a copy
    run once, the test passes. Its `reached` field, which a device's row gets from its address
    (`packages/client/src/mesh-api.ts`), is then always false for an app and a browser: read, not run. What that
    field should mean is that part's to say.
  - That door asks for an enrolment code without saying what it enrols, which now means a host or an app: it can't
    show a code for a browser ([a code says what it enrols](#what-a-host-accepts)). Read, not run.
- **A peer is asked on a connection it opened, in preference to being dialled.** It is how a host reaches a browser
  at all, and how it tells a device that signed no address. It is applied to every peer, so every implementation
  has to answer streams on a connection whichever side opened it. Part 5c's hand-written client
  (`apps/nsh-mesh/src/client.ts`) answers only on connections it accepted: a host that it told of a change asks it
  on the connection it dialled, is never answered, and that proof fails with "The host never took the operation this
  device signed". Seen in that part's CI, on macOS, and over iroh's Node.js binding. Nothing falls back: the stream
  opens, and isn't read.

Two ways out of the second, neither built: that proof's client answers on the connections it dialled, as the mesh's
own client does; or the endpoint dials a peer wherever a request carried an address, and uses the connection the
peer opened only where there is nowhere to dial, which is a browser and a device being told of a change. The second
would keep a peer written by hand working, and would dial an app as part 5a did.

## What it doesn't protect against

- **Whoever serves the page**, as above, and anyone who can inject script into it.
- **Whoever reads the browser's files on the computer.** WebCrypto keeps a key from scripts. It promises nothing
  about the profile directory, where the key is kept.
- **A relay learns who talks to whom**, as for hosts, and learns it of every browser, since a browser has no
  other path.
- **A lost key is a lost device.** Browsers drop storage: Safari after seven days without a visit, any browser when
  its user clears a site's data, a private window when it closes. The device is then enrolled again as a new one,
  and the old one stays in the log until it expires or is removed.

## What was checked

`node --import tsx packages/mesh-wasm/proof/run.ts` is the proof. It starts a host as `pikibun connect` does
(`HostMesh`, with iroh's Node.js binding and sessions on the deterministic test model), founds a workspace, serves
`proof/page.html` with the policy above, drives a headless Chrome or Chromium through its debugging port, and fails
unless every step below held. `--relay default` uses iroh's public relays, `--relay local` starts iroh's relay on
the computer (`cargo install iroh-relay --version 1.5.0 --features server --locked`), and `--keep` only serves, for
a browser one opens oneself. The page's little client of the protocol is written by hand (`proof/client.ts`); the
real one is part 5a's. The script starts the browser with no proxy, unless told `--system-proxy`: Chromium takes a
proxy from the environment, and through one that lets no relay through, a page never reaches one.

- **A peer.** Everything under [What works](#what-works), each claim checked from the host's side too: the host's
  own log lists the browser as the page read it, and the session the page started is the one the host keeps.
- **The transport's contract, against the binding.** A stream learns that its peer stopped reading (1 to 4 ms), and
  a write after that fails. A read that waits, on a stream nobody writes to, is given up by a stop within a
  millisecond. A write that waits, because nobody read the 1,216 KiB before it, is given up by a reset as fast. A
  read fails when the peer resets. An endpoint refuses `"none"` for relays, a `bind`, a key that isn't 32 bytes,
  and a plain relay from an HTTPS page.
- **The transport's contract, between two endpoints of one page** (`proof/transport.ts`): the cases part 5a holds
  the Node.js backing to (`tests/mesh-transport.test.ts` on its branch), written again for a relay. An endpoint's
  key is the public half of the 32 bytes it was given, as WebCrypto derives it, so a device key means the same to
  iroh and to the logs. A connection is dialled by key and relay alone, tells each side the other's key, says it
  goes through a relay, and says when it closed. 200,000 bytes arrive whole and in order, then the end, again and
  again; each side writes its own half; a reset, a stop and a closed connection each end what waited on them. An
  endpoint turns a connection away, finishes no handshake of another protocol, and has no next connection once it
  is closed. One thing differs from two endpoints on one computer without a relay: a dial that is turned away, or
  is of another protocol, can arrive a second time before its dialler gives up, so whoever accepts sees it twice.
- **The keys.** The page makes a device key; exporting it is refused; the page is loaded again and finds the same
  key, still not exportable. An operation it signs is verified in Node.js. Each load connects with another
  connection key to a stand-in for a host, which is iroh's Node.js binding answering `challenge` and `device` as
  [above](#what-a-host-accepts): it takes the device key for the key the binding proved, refuses the same
  proof sent again, and the check refuses a proof for another connection, host, nonce or device.
- **Its storage.** Six openings at once make one key (in one page, not in several tabs). A stored key that can be
  exported, and one that isn't its record's, are each replaced by a new one.
- **The rules**, and a browser without Ed25519, as [above](#the-rules-in-a-browser).

Eight things were then broken, one at a time, to see the proof fail for each: the statement without its
connection key, without its host and without its nonce; a device key made exportable; a stored key taken though
it could be exported, and though it wasn't its record's; and a stop and a reset that left the read or the write in
flight waiting. The proof failed for seven. The eighth, the stop, passed: the check stopped a watch, whose next
frame arrives by itself and ended the read anyway. It now reads a stream nobody writes to, and fails as it should.

CI's `mesh-wasm` job builds the crate with the pinned toolchain and runs the proof with `--relay local` in the
runner's Chrome, so it needs no relay on the internet. It runs for a pull request that changes the package, the
shared code, the host's mesh or the two test files, and for everything that isn't a pull request. Its first run,
with nothing cached, took under six minutes, most of them compiling the two tools and the crate; the next, with
what cargo had built kept, a minute and a half. Through iroh's
public relays the proof was run by hand, four times, and once more with the page served from an `https://` address
through a tunnel.

In Firefox the proof's pages were opened by hand, twice, with a script that isn't in the repository: Firefox 159
as Playwright ships it, headless, with the relay on the same computer. Everything above held there: the first
answer came 0.62 to 0.64 seconds after the page began to load, the transport kept its contract, the key couldn't
be exported and outlived the page, and the 26 tests passed. Playwright's WebKit didn't start on that computer, so
nothing is known of it.

## Not checked, not built

- **Safari and any other WebKit, and a phone's browser.** Safari's seven days in particular. Firefox as Mozilla
  ships it, and Firefox through a relay on the internet. Nothing in CI runs any browser but the runner's Chrome.
- **The host's half** of the connection key, and with it a browser enrolled by a key it can't export against a
  real host: the stand-in proves the exchange and the check, not a host's use of them.
- **Part 5a's endpoint over this transport, in the repository.** It was tried on a developer's computer, with
  5a's branch as it stood (`5030c8e9`) merged into this one: its app's side, `MeshClient` over the shared endpoint
  with its logs kept in memory, ran in the page unchanged, was enrolled by a code, listed the workspace's sessions
  on its host, started one and followed its view. The proof here drives the transport through a client of its
  own, and takes that page in once both parts are on the cut-over's branch.
- **A host opening a stream on a connection a browser opened**, which is how a host would tell a browser anything.
- **A page that stays open**: a tab in the background, where browsers slow timers down; a computer that sleeps; a
  network that changes; a connection held for hours and proven again each quarter of one.
- **A relay of one's own with a real certificate.** Only iroh's public relays were used over TLS.
- **Large answers and many streams** through a relay: the proof moves 8 MiB locally and 1 MiB through the public
  relays, on one stream.
- **A worker.** iroh runs on the page's thread here.
- **Later versions.** iroh 1.5.0 in the browser talks to the binding's 1.2.0. Nothing says the next of either will.
- **The app.** Bundling the WebAssembly into the web client, its page policy, and asking a person to enrol are
  part 5d's.
