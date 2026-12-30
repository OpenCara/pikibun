# Native Shell's backing: iroh in a Rust module of the app

Status: built on the branch of [the cut-over](mesh.md#the-cut-over), as part 5c of
[step 5](mesh.md#step-5-in-parts): a Rust module of the Native Shell app that carries iroh
(`apps/nsh/ext/pikibun-mesh`), a cut-down app that proves it against a Pikibun host (`apps/nsh-mesh`, run by
`scripts/mesh-native.ts` as `pnpm test:mesh-native`), and a workflow that runs the proof
(`.github/workflows/mesh-native.yml`). The app itself (`apps/nsh`) links the module in every package but the web's,
and was run with it headless and in a terminal
([How the module is switched on](#how-the-module-is-switched-on), [The app itself](#the-app-itself)). [What was run, and where](#what-was-run-and-where)
says what was checked, and [Not built, not checked](#not-built-not-checked) what wasn't.

[Decision 11](mesh.md#decisions) made phones and desktop apps peers through iroh in a Rust module of the Native Shell
app, and said nobody had tried it, and that an app with a Rust module builds every target from source. This note is
what trying it found.

## In short

- **It works.** A Rust module gives TSX an iroh endpoint, its connections and their streams as promises, with bytes as
  `Uint8Array`. A cut-down app with it reached a host that runs iroh's Node.js binding 1.2.0, pinged it, was enrolled
  by its code as an `app`, fetched and verified its person's log, signed an operation the host then came and took,
  and listed, started and watched a session: on Native Shell's engine alone, in a terminal, in desktop windows and
  in an iPhone simulator, on Linux, macOS and Windows, each time with the host on the same computer. On Windows it
  listed sessions and started none, since a host there starts none without its sandbox. It did so twice, with a
  little client written for the proof and with [part 5a's](mesh-apps.md) own endpoint and `MeshClient`, which run in
  Native Shell's engine as they are. It was packaged for all five native targets, Android among them, and ran on no
  phone
  ([What was run, and where](#what-was-run-and-where)).
- **Native Shell's engine has the cryptography the rules need.** Ed25519 and SHA-256 are in its WebCrypto, and random
  logs settle there to the states Node.js computes. The module signs, verifies and hashes nothing; it derives a public
  key from a secret, which the engine can't ([The rules in Native Shell's engine](#the-rules-in-native-shells-engine)).
- **Building from source is less of a change than decision 11 feared.** A release's macOS, Windows and iPhone apps
  are built from source on CI's runners already. The module adds about 8 MB to a stripped binary, measured on macOS
  alone, and nothing on the web as long as the web build doesn't list it. What does change: Linux, Android and the terminal app's four hosts, which are
  prebuilt today, and every job that tests the app ([What it costs](#what-it-costs)).
- **An app has nowhere good to keep its key yet.** Native Shell's storage is one plain file. The module could keep the
  key in the system's keychain, which nothing here builds
  ([Where an app keeps its key and its logs](#where-an-app-keeps-its-key-and-its-logs)).
- **The app itself reaches the mesh where it is built with the module** (part 5d): its own screens were enrolled by
  a host's code and started a session, headless and in a terminal, on Linux. Every package of it but the web's is
  built with it, and so are the terminal app's four hosts ([The app itself](#the-app-itself)).

## The module

`apps/nsh/ext/pikibun-mesh` is an nshm: a Cargo library with a `#[native_module("pikibun-mesh")]` entry, which an app
lists in `nsh.json` `"dependencies"` by path and imports from TSX by that name. Native Shell generates its TypeScript
declarations from the Rust signatures (`.nsh/types/pikibun-mesh.d.ts`), with each item's doc comment, which is why
the Rust sources carry doc comments on what TSX sees and no other comment.

| TSX | What it is |
|---|---|
| `Mesh.open({ secret, alpn, relays, relayTokens, bind, streams })` | Opens an endpoint: a promise of a `MeshEndpoint`. `relayTokens` gives each relay, in order, the token it is presented ([Pikibun's releases by a token](mesh-relays.md#pikibuns-releases-by-a-token)) |
| `Mesh.publicKey(secret)` | The public key of an Ed25519 secret key, both 32 bytes |
| `Mesh.available()`, `Mesh.irohVersion()` | Whether this build carries iroh (the web's doesn't), and which |
| `MeshEndpoint` | `key`, `address()`, `addressChanged(after)`, `online(timeoutMs)`, `connect(peer)`, `accept()`, `networkChanged()`, `close()` |
| `MeshIncoming` | `accept()`, `refuse()` |
| `MeshConnection` | `peer`, `limitStreams(most)`, `open()`, `accept()`, `path()`, `closed()`, `closeReason()`, `close()` |
| `MeshStream` | `write(bytes)`, `finish()`, `reset(code)`, `stopped()`, `read(most)`, `stop(code)` |

It is the transport and nothing more: it knows nothing of requests, JSON, logs or limits. A TSX file of under eighty
lines (`apps/nsh-mesh/src/transport.tsx`) turns it into the `MeshTransport` the mesh's shared endpoint is written to
([What a platform supplies of iroh](mesh-apps.md#what-a-platform-supplies-of-iroh)), and moves into the app with part
5d. The shared endpoint and the app's side on it, `MeshClient`, run over it unchanged ([The proof](#the-proof)).

### How a call crosses

- **Bytes are `Uint8Array`s** both ways, where iroh's Node.js binding takes and returns arrays of numbers
  ([What iroh costs](mesh.md#what-iroh-costs)).
- **A call that waits returns a promise.** Native Shell runs such a call as a task on its engine's thread, inside a
  tokio runtime of its own. The module keeps a runtime of its own beside it, two threads named `pikibun-mesh`, runs
  iroh there, and has the engine's task wait for that work's handle. So iroh never runs on the thread that draws the
  app, and doesn't share Native Shell's two task threads.
- **A promise nobody waits for any more is cancelled**: when the engine drops a call's task (the app's VM closed, a
  test ended), the work behind it is aborted. Reading a stream is safe to cancel.
- **Objects are Native Shell classes** whose Rust value lives until the JavaScript object is collected, or
  `dispose()` is called. An endpoint whose object goes is closed, and every endpoint an app's VM opened is closed
  when that VM goes (a reload while developing, the end of a test).
- **Nothing calls back into JavaScript.** The one place the interface wants a callback, watching the endpoint's
  address, is a promise instead: `addressChanged(after)` resolves once the address has changed more often than
  `after` says, and the adapter asks again.
- **A failure is an `Error` with a `code`**: `ERR_PIKIBUN_MESH`, `ERR_PIKIBUN_MESH_STOPPED` for a stream this side
  stopped or reset, `ERR_PIKIBUN_MESH_CLOSED`, and Native Shell's `ERR_ACCESS_DENIED`. A wrong argument (a key that
  isn't 32 bytes, an address that isn't `ip:port`) is a `TypeError` or `RangeError` before anything is opened.

### Where it differs from the Node.js binding

| | iroh's Node.js binding 1.2.0, as `apps/runner/src/mesh/endpoint.ts` uses it | The module |
|---|---|---|
| iroh | 1.2 | 1.6.0, the Rust crate |
| Bytes | `Array<number>` | `Uint8Array` |
| Stopping a stream | Waits behind the read in flight, so a host learns of it at its next frame | Ends the read in flight at once: 0 or 1 ms later in the runs here, and once 11 ms |
| A peer's streams | `setMaxConcurrentBiStreams` once a connection is accepted | The same call, and `streams` when the endpoint is opened, which holds from a connection's first stream ([below](#a-peers-streams)) |
| The path in use | Read from the connection, at once | The same; the adapter wraps it in a promise |
| An address watch | A callback | A promise that the adapter asks again |
| A change of network | Nothing to call | `networkChanged()`, which the app calls when its own networks change ([mesh-apps](mesh-apps.md#what-it-asks)) and when it comes back from the background ([below](#the-app-itself)) |
| Lookup service | `presetMinimal`: none | `presets::Minimal`: none |

### A peer's streams

A host limits each connection to 16 open streams by calling `setMaxConcurrentBiStreams` once it has accepted the
connection ([Requests](mesh.md#what-is-built)). That call can't take back what the handshake allowed: iroh's default
transport parameters hand a peer 100 two-way and 100 one-way streams, and the later call only withholds new ones until
the open count falls under the new limit (`set_max_concurrent` and `ensure_remote_streams` in noq-proto 1.6.0). The
proof tries it against a host, by opening 48 streams on one connection
([What was run, and where](#what-was-run-and-where)).

In Rust the limit can be part of the endpoint's transport configuration, where it is in the handshake. So `Mesh.open`
takes `streams`, the most two-way streams a peer may hold towards this endpoint, and then allows no one-way stream;
the transport's check opens that many and finds the next one waiting. `MeshTransportOptions.streams` is this option.
iroh's Node.js binding takes a limit only on a connection it has accepted, so the shared endpoint counts for itself
on every backing, and answers 16 of a connection's streams at a time
([How many streams a peer holds](mesh-apps.md#how-many-streams-a-peer-holds)).

### What it may reach

Native code isn't held by an app's `capabilities`: Native Shell checks its own modules' calls, and a Rust module checks
its own. So the module does:

- **An endpoint opens only where the app may reach every host** (`"network": { "hosts": ["*"] }` in `nsh.json`, which
  the app has): an endpoint dials peers and relays at addresses nobody knows in advance. Otherwise `Mesh.open` throws
  `ERR_ACCESS_DENIED`.
- **A test's app opens one only with `network: "live"`**, as Native Shell's own sockets do: without it `Mesh.open` is
  refused before any socket is bound.

Native Shell's limits on sockets, in flight data and memory don't count what the module holds. The bounds are the
endpoint's own ([Requests](mesh.md#what-is-built)), kept by the code above the transport.

### What of iroh it is built with

- **`tls-ring` and nothing else of iroh's features**, where iroh's default is four. Not `portmapper` (UPnP, PCP and
  NAT-PMP, which ask the local network's router: UPnP's multicast needs an entitlement from Apple on an iPhone),
  not `fast-apple-datapath` (system calls Apple doesn't document, which its review may refuse), not `metrics`.
  Which of them the hosts' Node.js binding is built with wasn't checked, nor what leaving port mapping out costs a
  desktop app behind a home router.
- **An iPhone asks its owner before an app reaches the local network**, which a direct path to a host on the same
  Wi-Fi is. The module's manifest carries the sentence iOS shows then (`NSLocalNetworkUsageDescription`), and Native
  Shell merges it into the app's `Info.plist`: seen in the package built here, not on a phone.
- **A relay's certificate is checked against the roots compiled in** (Mozilla's, `webpki-roots`), not the system's
  store. So a relay with a certificate from a private authority is refused; one addressed by `http://` has none.
- **No lookup service**, as on hosts: a peer is dialled by an address that carries its relay or its own addresses.
- **The versions are pinned**: `iroh = "=1.6.0"`, `nsh-core = "=0.11.1"` and `tokio = "=1.54.1"` in `Cargo.toml`,
  Rust 1.100.0 in `rust-toolchain.toml`, which is the release part 5b's crate pins, and every crate below them in the
  lock files the proof keeps
  ([What it costs](#building-from-source)).

### On the web

Native Shell builds an app's Rust for the web too, to WebAssembly. There the module compiles to two functions:
`Mesh.available()` is `false` and nothing opens. A browser's backing is
[part 5b's](mesh-browser.md), and the web build needn't list this module at all
([How the module is switched on](#how-the-module-is-switched-on)).

## The proof

`apps/nsh-mesh` is an app of one screen beside the real one, with the module, a text field for an enrolment code and
the lines of what it did. `pnpm test:mesh-native` (`scripts/mesh-native.ts`) drives it with Native Shell's test runner,
which opens the app headless on the engine, or with `--target` in a terminal, a desktop window, a simulator:

1. **Node.js settles 300 random logs of people and 300 of workspaces**, with the generators of
   `tests/user-log.test.ts` and `tests/workspace-log.test.ts`, and hashes the states. The app must settle the same
   logs to the same hashes ([The rules in Native Shell's engine](#the-rules-in-native-shells-engine)).
2. **The app builds**, which compiles Native Shell's crates and iroh's with the pinned Rust. It comes before the host,
   since a cold build outlasts an enrolment code's fifteen minutes: the first run on a macOS runner proved that.
3. **Two endpoints in the app talk to each other**, to check what `MeshTransport` promises, where a host can't be
   made to show it: a body of several pieces, a read's end, a stop during a read, a reset, the limit of streams, a
   refusal, another protocol's dial, a closed connection and a closed endpoint (`src/conformance.ts`).
4. **A Pikibun host starts**, the same `HostMesh` as `pikibun connect` runs, with iroh's Node.js binding, no relay and
   loopback alone, founds a workspace and makes an enrolment code.
5. **The app is given the code and opens the mesh's own `MeshClient`** (`packages/client/src/mesh-client.ts`)
   over the module, with what it keeps in memory and the module's `publicKey` as its `MeshKeys`
   (`src/shared-proof.ts`). The shared endpoint pings the host. The client makes its device key, is enrolled as an
   `app`, pulls and judges its person's log and its workspaces', and signs where it is reached; the proof
   waits until the host holds the person's log exactly as the app does, which it can only once it has come for that
   operation. Then the client syncs, lists its workspaces, asks the workspace's host for its sessions, starts one and
   follows its view until the first arrives.
6. **The app is given a second code** and does the same as a second device, with a little client of the protocol
   written for the proof before part 5a's was there (`src/client.ts`), which speaks to the transport directly:
   - makes a device key in the engine, and opens an endpoint with it;
   - pings the host;
   - tries to hold 48 streams open at once ([A peer's streams](#a-peers-streams));
   - is enrolled as an `app`;
   - fetches its person's log, verifies every operation's signature and hash, and settles it with the shared rules
     to find itself among the devices;
   - signs an operation of its own (where it is reached), tells the host its log changed, and answers when the host
     dials it and asks for the log: so the host accepted a connection from the app's key, and the app one from the
     host's;
   - asks which workspaces the host keeps, fetches and settles the workspace's log;
   - lists the workspace's sessions, starts one, lists again, watches its view and stops watching.
7. **The host is asked what it holds**: its person's log must list two `app` devices, each with the address it
   signed, and its sessions the two the app started.

With `--relays default` the host and the app use iroh's public relays: the codes name the host by its relay alone,
and the proof's little client waits for a relay of its own and names itself by that alone, in the operation it signs
and to the host that is to dial it. `--package <target>` packages the app for a target instead, to see that it builds and how large
it is. `--update-locks` takes the lock files a build wrote as the pinned ones.

`.github/workflows/mesh-native.yml` runs these as eleven entries (five of them paused), each a job but the macOS
ones, which run one after another in a single job with one cache: GitHub grants the repository one or two hosted
macOS arm64 runners at a time, and of three macOS jobs asking at once one or two often went without for 15 minutes
and were cancelled with no steps, which failed 16 of 22 runs on main in a week with no test failed (#875). A `report`
job then says in the run's summary whether a test failed or a job only never got a runner. Pull requests that change what
it builds (the module, its locks, the terminal's host, the manifest, the proof app, the scripts that link it, the
workflow and its Cargo action) or the logs' rules the proof checks the engine against run its macOS entries, once they
are ready for review (on a draft, by hand). The macOS job is GitHub's, not our own Mac's
([CI's own Mac](security-rationale.md#cis-own-mac)): it runs on main with the `rust-cache-write` environment's keys. The rest of the mesh's TypeScript in `packages/shared`,
`packages/client` and `apps/runner`, which nearly every mesh pull request changes and which builds nothing there, runs
the whole matrix on main once merged, as the changes above do, every night at 02:17 UTC, which also keeps the caches
warm, and by hand. A break that only the linked module or only Windows shows then shows on main or the next morning. It is a workflow of its own and not a job of
`ci.yml`, so a pull request's `verify` doesn't wait for it. A job with nothing built compiles Native Shell and iroh,
some 700 crates, and the slowest took an hour; so each builds with huacnlee/cargo, the Cargo Native Shell recommends,
which builds the crates from crates.io once for every build of the job (`.github/actions/cargo`), with no debug info
and no incremental state, as Native Shell's own CI builds. That alone took the slowest job from 64 minutes to 44.
Each job also keeps those crates for its next run, and the job only compiles what changed and links: proof (Windows)
took 6.5 minutes from its cache, proof (Linux) 5.5. A job's cache is 0.4 to 1.8 GB compressed and the 24 jobs' some
20 GB, twice the 10 GB GitHub's Actions cache keeps for a repository: there the first run that saved them all evicted
every other cache, main's included, and each pull request would keep a copy of its own. So they live in a Cloudflare
R2 bucket, `pikibun-ci-cache` (Eastern North America), one zstd tarball an object, `cargo/<key>.tar.zst`, which every
branch and pull request reads and only runs on `main` or a tag write ([why](security-rationale.md#cis-rust-build-cache)): R2 has no egress fees, keeps 10 GB free and bills $0.015 a GB-month past it, and the
bucket deletes an object 14 days after it was written. R2's lifecycle rules count only from the upload, so a restore of
the job's own key copies the object onto itself (`copy-object`, inside R2, one write), which starts its 14 days again:
only a cache no job used for 14 days goes, and "newest" means the one used last. `.github/actions/cargo` restores the
job's key, or else the newest of its name, and `.github/actions/cargo/save` stores a new one after the build, both through the AWS CLI the
runners carry (`r2.sh`). The bucket has two S3 keys, each an API token scoped to that bucket alone. The write key,
`R2_WRITE_ACCESS_KEY_ID` and `R2_WRITE_SECRET_ACCESS_KEY`, is a secret of the `rust-cache-write` environment, whose
deployment branches are `main` and the release tags, so only a run there has it (a job's `environment:` is empty on
any other run). The read-only key, `R2_READ_ACCESS_KEY_ID` and `R2_READ_SECRET_ACCESS_KEY`, is a repository secret that
pull requests restore with. The keys reach those two steps alone, never a build's steps, whose build scripts could
read them, and the save step only the write key on a run that saves; `R2_ENDPOINT` and `R2_BUCKET` are variables. A
fork's pull request gets no secrets and builds with nothing cached.

huacnlee/cargo collects its own builds after a build, at most once an hour: a project's units unused for a day, and
older builds of a rebuilt dependency after a day. On a runner "used" meant when the restored cache was saved, and the
save skipped a key restored as it was, so a day after a cache's upload the first build of every job deleted most of
what it had restored and compiled it again, run after run, until the lockfiles changed: on December 7th the headless
runner took 5 to 10 minutes where it had taken 4 to 12 seconds, from the same cache, and the workflow 37 minutes
where it had taken 8. So `.github/actions/cargo` turns that collection off (`[build.gc] enabled = false`: the runner
is thrown away after its job), and the save stores the job's key again whenever its builds compiled crates into
`shared-deps` all the same, telling them by the inodes of their `.rlib` and `.rmeta` files against the list taken
after the restore, and lists them in the log and, after an exact restore, the job's summary. Without the collection,
a cache restored from an older one keeps that one's builds of crates since updated, so the key names its month
(`cargo-v3-…-YYYYMM-…`; v3 since pull requests stopped saving) and each job's first run of a month builds from nothing.
A cache isn't saved past 4 GB compressed (`CARGO_CACHE_MAX_BYTES`), and within a month that is where a job ends up,
not an anomaly: the archive keeps every build it ever restored, so it grows under an unchanged key too, and an upgrade
of Native Shell adds a whole generation of crates beside the old one (after 0.10.1 on December 21st, four of the six
jobs were over it on every run, restoring the last archive that fit and rebuilding 30 to 60 minutes, #874). So the
save measures the job's builds on disk first and, in proportion to the archive it restored, skips packing one that
would clearly pass the limit; and when one would, it starts a new generation instead of dropping the archive every run:
it writes an empty object, `cargo/<prefix>fresh`, and a restore takes no archive of the job written before it, so the
next run on main builds from nothing once and saves a small archive that later runs restore. A job that built from
nothing and is still over the limit starts none, since that wouldn't help: the limit or the job has to change. Either
way the job's summary says the cache wasn't saved.
Two things follow from that Cargo. Its version is its own, not the Rust's, so `scripts/nsh.mjs` and
`scripts/mesh-native.ts` check the pinned Rust by `rustc --version`, the rustup proxy that `RUSTUP_TOOLCHAIN` still
picks. And it keeps builds in its own directories whatever `CARGO_TARGET_DIR` says, so `packages/tui/scripts/host.mjs`
takes the terminal host from the executable Cargo's JSON messages name rather than from a path in a target directory.

### What was run, and where

Nothing that opens a socket ran on the computer this was written on (an Apple silicon Mac, macOS 26.6): its session
sandbox refuses to bind one. There the module and the app were built and type-checked, the tests that need no network
ran, and packages were built to be weighed. Everything between two endpoints ran on GitHub's runners, each a host and
an app on one computer over loopback, with no relay.

| Where | On Native Shell's engine alone (headless) | In a terminal (`--target tui`) | In a window |
|---|---|---|---|
| Linux x64 (`ubuntu-latest`) | All of it | All of it | All of it, in a GTK window on a virtual display (`--target linux` under Xvfb) |
| macOS arm64 (`macos-latest`) | All of it | All of it | All of it, in an AppKit window (`--target macos`) |
| Windows x64 (`windows-latest`) | All of it but starting a session | All of it but starting a session | All of it but starting a session (`--target windows`) |
| An iPhone simulator, on `macos-latest` | | | All of it (`--target ios`) |

"All of it" is the seven steps above: the rules' random logs, the transport's contract, and against a host a ping, the
streams, the enrolment, the person's log, the signed operation the host came for, the workspace's log, and a session
listed, started and watched, by the mesh's own client and again by the proof's. On Windows the app lists the
workspace's sessions and starts none: a host starts a session without its sandbox only on a POSIX computer
(`tests/mesh-sessions.test.ts` skips there for the same reason).

What the runs measured of a host:

- **A ping**, its dial included, was answered in 2 to 23 ms on Linux and Windows, in 2 to 62 ms on the macOS
  runners, and in 65 to 571 ms in the simulator, always on a direct path. The longest was the app's first use of
  the network.
- **The host's iroh let the app hold 48 streams open at once**, each time, though the host asks it for at most 16
  once it has accepted a connection ([A peer's streams](#a-peers-streams)).
- **Stopping a watch** ended the read in flight at once: 0 or 1 ms later, and once 11 ms.

**Through relays** (`--relays default`, on Linux, headless): the host's codes named it by its relay alone
(`use1-1.relay.n0.iroh.link`, one of iroh's public relays), and both clients reached it and ran to the end. The
proof's client had a relay of its own before it signed, and named itself by that alone; the host dialled it there and
took its operation, and the host's log ends with both of the app's devices reached at that relay and nowhere else.
The first ping took 212 ms for the mesh's own client and 117 ms for the proof's, and iroh called the path direct by
then: on one computer it finds the direct path at once, so no run here says how a relayed path carries a session.
That job may fail without failing the workflow, since the project doesn't run those relays; it passed both times it
ran.

**Packaged and not started**: the app for macOS, Windows (with its installer), Linux, Android (two ABIs, signed with
the debug key) and iPhones (unsigned), each on a runner of that kind and Android on Linux
([Size](#size)).

## The rules in Native Shell's engine

`packages/shared/src/mesh-log.ts`, `log-rules.ts`, `user-log.ts` and `workspace-log.ts` had only run in Node.js. They
run unchanged in Native Shell's engine (QuickJS, with a standard library that has WebCrypto):

- **Ed25519 and SHA-256 are there**: `generateKey`, `sign`, `verify`, `importKey` of a raw public key, `exportKey`,
  and `digest`. RFC 8032's first three test vectors sign to the same bytes.
- **300 random logs of people and 300 of workspaces settle to the same states as in Node.js**: 15,150 operations each,
  every log in three orders, compared by the SHA-256 of the states' canonical JSON, on every platform below.
- **It is fast enough**, and four to ten times slower than Node.js at settling logs. GitHub's runners differ from
  run to run, so theirs are ranges:

  | Where | Signatures a second | Verifications a second | The 600 logs in the engine | In Node.js |
  |---|---|---|---|---|
  | The Mac (M3 Max), headless | 35,000 | 26,000 | 19 s | 3 s |
  | Linux x64, GitHub's runner | 20,000 to 24,000 | 20,000 to 23,000 | 37 to 50 s | 7 to 10 s |
  | Windows x64, GitHub's runner | 20,000 to 29,000 | 21,000 to 28,000 | 33 to 46 s | 5 to 8 s |
  | macOS arm64, GitHub's runner | 16,000 to 26,000 | 10,000 to 18,000 | 22 to 50 s | 4 to 12 s |
  | An iPhone simulator on that runner | 16,000 to 21,000 | 8,000 to 18,000 | 46 to 72 s | 5 to 7 s |
- **It agrees with Node.js on signatures that implementations disagree on.** Of the twelve cases of
  [ed25519-speccheck](https://github.com/novifinancial/ed25519-speccheck) (small-order keys and points, non-canonical
  encodings), both accept the fourth and refuse the rest. Hosts and apps that verified differently would settle one
  log to two states.

Three things differ from Node.js, and from what `apps/runner/src/mesh/device-key.ts` relies on:

- **A private key imported from a bare seed signs, but doesn't export.** PKCS#8 of the 32-byte seed alone, which is
  how a host turns its secret into a signing key, imports and signs correctly. `exportKey("jwk")` of that key fails,
  so the public key can't be had from it. Hence `Mesh.publicKey`, which the shared code takes as its `MeshKeys`
  ([The device key's signing](mesh-apps.md#the-device-keys-signing)).
- **A JWK private key without its public half doesn't import.** With `d` and `x` it does, and a key `generateKey`
  made exports both.
- **A refusal is a plain `Error`**, with a message about the engine's own exception types, never a `DOMException`.
  Code can catch it and can't tell why.

The repository's test files themselves can't be bundled for the engine: Native Shell's bundler refuses every `node:`
import before an alias could replace it. So the proof carries the two random-log generators
(`apps/nsh-mesh/src/random-logs.ts`), which Node.js and the engine both run, and none of the other tests of the rules.

## Where an app keeps its key and its logs

Part 5c was asked to say what there is, and built nothing of it. Part 5d built the plain version
([The app itself](#the-app-itself)): files under the app's data folder where it has one, and Native Shell's
`Storage` where it doesn't. The proposal below, for the key, isn't built.

**What Native Shell has.**

| | What it is | Where |
|---|---|---|
| `Storage` | Strings by key, 5 MB for the whole app, one JSON file rewritten whole after each change, made with the process's default permissions | `~/Library/Application Support/<id>/storage.json` (macOS), `%APPDATA%\<id>\` (Windows), `$XDG_DATA_HOME/<id>/` (Linux), the app's container (iOS), its private files (Android), `localStorage` (the web) |
| `fs/promises` | Files under the roots `capabilities.fs` grants, a write of at most 8 MiB | The desktops. Native Shell's documentation says both that it works on iOS and Android and that it refuses there; not tried |
| The keychain, the Keystore | Nothing ([longbridge/nsh#1061](https://github.com/longbridge/nsh/issues/1061)) | |
| A Rust module | Whatever Rust reaches | Everywhere but the web |

**The key's protection, if it were kept in `Storage` as sign-ins are today.**

| Platform | What protects the file |
|---|---|
| macOS | The user's `Library` is the user's alone. Any program the user runs reads it. A host's `device.json` is no better off, but is at least `0600` wherever it is |
| Windows | The profile's permissions: the user and administrators |
| Linux | The file's mode is the umask's, usually readable by everyone who can enter the home directory, which some distributions leave open: other accounts of the computer may then read it |
| iOS | The app's container, encrypted while the phone is locked before its first unlock. It is in the phone's backups, so a restored phone has the same device key as the old one |
| Android | The app's private files. Nothing in Native Shell's sources turns Android's automatic backup off (`allowBackup`), so the same may hold; not checked on a device |
| The terminal app | As its desktop |

A device key is meant to be one device: its person's log says which keys are theirs, and removing a device removes a
key. A key that travels in a backup is two devices nobody can tell apart.

**Proposed**: the module that carries iroh keeps the key, since it is the one native code every build has.

- On macOS and iOS the Keychain, as an item that never leaves the device
  (`kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly`); on Android a key in the Keystore that wraps the seed; on
  Windows the seed under DPAPI; on Linux the Secret Service where a session has one, and a `0600` file as a host's
  elsewhere, which is also all a terminal on a computer without a desktop has.
- The seed then needn't enter JavaScript at all: the module opens the endpoint from the key it keeps, and signs.
  The shared code already asks for a signer and not a key (`DeviceSigner`), so only `MeshTransportOptions.secret`
  would change, to the key's name.
- Until that exists, an app's device key is as exposed as its sign-in token is today, and 5d should say so where it
  enrols.

**The logs** are public to their readers and signed, so they need room and not secrecy. A person's log and a few
workspaces' can pass `Storage`'s 5 MB: a log holds up to 8,192 operations of a few hundred bytes each, and `Storage`
rewrites all of it at every change. So, proposed: one file for each operation, as a host keeps them
([Where the logs are](mesh-hosts.md#where-the-logs-are)), under the app's data directory, written by the module on
every platform (`LogStorage` is six calls: [what a platform supplies of storage](mesh-apps.md#what-a-platform-supplies-of-storage)),
with `fs/promises` as the fallback on the desktops if the module shouldn't touch files. The small things beside the
logs (which person, which workspaces: `MeshKeep`) fit `Storage`, but for the device key, which `MeshKeep` holds
as `device.json` unless the app keeps it elsewhere.

## What it costs

Measured on an Apple silicon Mac (M3 Max, 14 cores, macOS 26.6) with Rust 1.100.1, which the module pinned until it
took part 5b's 1.100.0, and on GitHub's runners with 1.100.0.

### Building from source

An app that lists a Rust module gets no prebuilt runner: Native Shell writes a Cargo workspace (`.nsh/rust`) that
depends on the module and on Native Shell's own crates from crates.io at the CLI's version, and builds what the
command needs: a small program that describes the module (for the TypeScript declarations), the headless runner for
`nsh test`, a host or a release runner for each target.

- **791 crates** in the workspace's lock for every target together, and 710 in the terminal host's, which is a
  workspace of its own. The targets built on the Mac (macOS, iOS, the terminal, the web) downloaded 816 crate files,
  130 MB packed. The pinned Rust is 451 MB, and 100 to 160 MB more for each further target's standard library.
- **3 to 9 GB of build output** for a job: 3 to 4 for one package, 5 for the headless runner, 7 to 9 once a terminal's
  and a desktop's host are built beside it. That is why the workflow doesn't cache it: packed, the output of the
  headless runner and the terminal's host was 1.4 GB for one runner, against the 10 GB a repository's caches may
  hold.
- **Native Shell keeps no lock file for an app's Rust**: `.nsh/rust/Cargo.lock` (a package's is in
  `.nsh/rust-describe` since 0.9.0) is written by the build and ignored
  by Git, so two builds may differ in every crate below the pinned three. The proof seeds it from
  `apps/nsh-mesh/locks/` before a build and fails if the build changed it. A release would have to do the same.
- **The web runtime needs a C compiler that targets WebAssembly**, for one of Native Shell's own dependencies (zstd).
  Apple's clang doesn't; Homebrew's LLVM does, as does clang on Linux.

### Time

Each with nothing built yet. The module's describing program comes first in every build and compiles iroh and Native
Shell's core; what follows it reuses that. GitHub's runners gave different times from run to run, the macOS ones up to
threefold, so theirs are the ranges of the runs here.

| What | The Mac | Linux runner | macOS runner | Windows runner |
|---|---|---|---|---|
| The describing program | 56 s to 1 min 11 s | 4 min to 5 min 39 s | 2 min 27 s to 7 min 47 s | 6 min 16 s to 10 min 39 s |
| Then the headless runner, for `nsh test` | 1 min 57 s to 2 min 21 s | 7 min 44 s to 10 min 37 s | 4 min 50 s to 13 min 21 s | 12 min 30 s to 14 min 25 s |
| Then the terminal's development host | 1 min 19 s | 5 min 23 s to 7 min 10 s | 3 min 24 s to 11 min 33 s | 8 min 27 s to 10 min 4 s |
| Then the desktop's development host | | 5 min 53 s to 6 min 13 s | 2 min 52 s to 12 min 26 s | 8 min 58 s to 10 min 49 s |
| The describing program and an iPhone simulator's development host | | | 2 min 25 s and 5 min 41 s; 5 min 14 s and 12 min 31 s | |
| The proof app's release runner, after the describing program | | 7 min 18 s | 10 min 8 s to 10 min 54 s | 9 min 30 s to 12 min 39 s |
| Its Android library, one ABI | | 5 min 23 s to 5 min 55 s | | |
| Its iPhone runner, release | 1 min 3 s | | 3 min 22 s to 7 min 2 s, after the simulator's host | |
| Pikibun's macOS runner, release | 1 min 17 s; 1 min 5 s without the module | | 8 min 36 s without the module, in the last release | |
| The terminal host, release | 1 min 34 s, with iroh or without | | | |
| Pikibun's web runtime | 2 min 23 s; 11 s to package the prebuilt one | | | |

So a job that tests or packages with the module spends 7 to 23 minutes building on a GitHub runner: 12 to 16 on
Linux, 7 to 20 on macOS, 17 to 23 on Windows. Today a job that tests the app builds nothing, and a release builds
for 8 to 9 minutes for macOS and for Windows and 15 for iPhones; on the Mac the module doubled the macOS build.
Caching Cargo's output would bring a build down to the few seconds a second step takes here, at 3 to 9 GB for each
job.

### Size

iroh's own weight, measured on the Mac with Pikibun's app and with a module that does nothing in its place:

| What | Prebuilt by Native Shell | From source, without iroh | With the module |
|---|---|---|---|
| Pikibun's macOS runner (arm64) | 53.8 MB | 53.5 MB; 40.6 MB stripped | 64.3 MB; 48.4 MB stripped |
| The terminal host (macOS arm64) | 50.8 MB | 66.7 MB; 50.3 MB stripped | 77.3 MB; 57.9 MB stripped |
| Pikibun's web runtime (`nsh.wasm`) | 9.0 MB; 2.1 MB with Brotli | | 9.3 MB; 2.6 MB with Brotli, built from source with the module's stub |

iroh adds 7.6 to 7.8 MB to a stripped binary, about a fifth. `nsh package` doesn't strip the runner it builds, so the
macOS app a release ships today is the 53.5 MB one. Why the terminal host built from source is 16 MB larger than the
prebuilt one, with no module at all, wasn't looked into.

The proof's app as each runner packaged it, with the module. It isn't Pikibun's app: it has one screen and no assets,
and `nsh package` builds a runner with only the features an app uses, so these say that each target links and
roughly how large iroh's targets come out, not what Pikibun's packages would weigh. The last release's are beside
them, where Linux's and Android's runners are the prebuilt ones with every feature:

| Target | The proof's app | Pikibun 0.45.0 as released |
|---|---|---|
| macOS arm64 | 55.9 MB, the runner in the `.app` | 24.7 MB, the `.dmg` |
| Windows x64 | 52.6 MB, the `.exe`; 14.8 MB, its installer | 16.3 MB, the installer |
| Linux x64 | 70.7 MB, the runner; 22.6 MB, the `.tar.gz` | 26.5 MB, the `.tar.gz` |
| Android, arm64-v8a and armeabi-v7a | 70.3 MB, the `.apk` | 90.5 MB, the `.apk` |
| iPhone | 54.8 MB, the runner in the unsigned `.app` | Not among a release's files |

### What releases and CI would have to change

What `release-app.yml`'s last run before the module (`app-v0.45.0`) did, and what linking it changes. Part 5c wrote
this before anything was changed; [the app itself](#the-app-itself) says what was then built.

| Target | Today | With the module |
|---|---|---|
| macOS | **Built from source already**: Native Shell 0.7's `nsh package` builds an app's own runner wherever `cargo` is on the path, with only the features the app uses, and takes the prebuilt one with a warning if that fails. 8 min 36 s, with whatever Rust the runner's image has | The same build with iroh's crates in it. It must pin its Rust and its lock file, and can't fall back |
| Windows | Built from source already, the same way: 7 min 59 s | The same. `Pikibun.exe` is then built in this repository's CI, so SignPath may sign it too, which the workflow's comment and `.github/signpath` say it may not |
| iOS | Built from source already, for `nsh-extra`'s push module: 4 min 36 s for that crate and 10 min 41 s for the runner | The same build, with one crate more |
| Linux | Prebuilt: the build is tried and fails on a runner without GTK's headers, and `nsh package` warns and takes the prebuilt runner | `libgtk-4-dev` and `libwebkitgtk-6.0-dev` on the runner, which is all the proof's package needed, and a binary tied to that runner's glibc |
| Android | Prebuilt, the same way: "building libnsh.so for arm64-v8a failed" on a runner whose Rust has no Android target | Rust's Android targets, one for each ABI the package has (two today), with the NDK the runner has: all the proof's package needed. Two builds of five to six minutes |
| The terminal app | Six prebuilt hosts, checked against pinned digests and packed in under a minute on one runner | Six builds: Linux x64 and arm64, macOS arm64 and x64, Windows x64 and arm64, each on a runner of its kind or cross-compiled. Native Shell 0.8 had no command that built a host without running it: the proof's came out of `nsh test --target tui --release`. The releases build what that writes with plain Cargo, from `apps/nsh/tui`; 0.9's `nsh package --target tui` builds one with the app on the machine it runs on, which they could use instead (`docs/design/upstream-workarounds.md`) |
| The web (pikibun.com, the image, `pikibun serve`) | The prebuilt runtime, packaged in 17 seconds | Untouched, if the web build doesn't list the module. If it did: Rust and its WebAssembly target in CI's `client` and `image` jobs and in the `Dockerfile`, two and a half minutes more on the Mac, and a larger runtime |
| `pnpm test:client`, `pnpm typecheck` | The prebuilt headless runner, and `nsh check` with no Rust | Untouched if the tests stand in for the module, as they do for push. If they link it: Rust in CI's `client` and `checks` jobs, twelve minutes more for the tests each time nothing is cached, and one to two for the check |

## How the module is switched on

`apps/nsh/nsh.json` lists no dependency: `scripts/nsh.mjs` adds the module to the manifest for one command, by its
path, as it adds `nsh-extra` for iOS ([`NSH_TARGET_MODULES`](upstream-workarounds.md#native-shell)), and takes it
out again.

- **Every package links it, but the web's** (`nsh package`, for macOS, Windows, Linux, Android and iPhones): a
  package without it would reach nothing, and there is no building one. So a package is always built from source,
  and a build that fails has no prebuilt runner to fall back on.
- **A test, a run or a bundle links it only where told to** (`PIKIBUN_NSH_MESH=1`). The app's own tests stand in
  for the mesh at that seam, and need no Rust.
- **Never the web build**, which reaches the mesh through iroh in WebAssembly ([part 5b](mesh-browser.md)).

With it:

- **The Rust the module pins** (`rust-toolchain.toml`, through `RUSTUP_TOOLCHAIN`), and a build that stops where
  another is on the path.
- **The crates are pinned**: `apps/nsh/locks/Cargo.lock` is copied to where Cargo reads it, and a build that
  resolved anything else fails. Where that is depends on the command (`rustWorkspace` in `scripts/nsh.mjs`): `.nsh/rust`
  for a test and a run on this computer, `.nsh/rust-describe` for a package and a bundle since Native Shell 0.9.0. A
  build fails, too, where Native Shell wrote no workspace in the one expected. Until the upgrade to 0.11.1 packages
  weren't pinned: their lock still went to `.nsh/rust`, which a package no longer reads, and the check compared that
  untouched copy with the file it came from. `PIKIBUN_NSH_UPDATE_LOCKS=1` writes what it resolved back, to review. A terminal
  host has a lock of its own (`apps/nsh/tui/Cargo.lock`, [the terminal app](tui.md#the-host-is-built-with-iroh)),
  and so do the iPhone, Mac and Android builds (`locks/extra.Cargo.lock`), which link `nsh-extra` too: Native Shell names an app's
  programs after its modules, so two modules make other names than one.
- **One file of the app says whether iroh is there**: `apps/nsh/src/lib/mesh-module.ts`. As it is checked in it
  loads nothing; a linked build's copy, written for that command, imports the module by name.
- **While such a build runs, the app's folder holds the linked manifest and that file**, so another build of the
  app started meanwhile takes them too, and a build that is killed leaves them: `tests/nsh-download.test.ts`
  fails on a manifest or a file checked in that way.
- **Native Shell's Rust workspace is written again where the modules changed** since the last build
  (`.nsh/modules.json`): it keeps the programs of the last set of modules beside the new ones, under other names,
  and Cargo then finds no package by the name it is asked for.

Two things the first try of this found. Importing the module by a name held in a variable works where it is linked
and is refused, as a rejection the app can catch, where it isn't, in a test and in an app's bundle alike; but the
web build then stops linking the app's modules to their files, and its page needs `blob:` and inline scripts,
which the page's policy refuses. And importing the app's own engine code lazily made Native Shell's bundler split
it off with modules the rest of the app uses, which were then read before they were ready. So the import is by
name, in a file of its own that a linked build swaps, and the engine code is imported with the rest: 100 KB more
of the web build's JavaScript, which a page never runs.

## The app itself

`apps/nsh/src/lib/mesh-engine.ts` is what the terminal and native builds reach the mesh by: the module behind the
transport the shared endpoint is written to, the mesh's own client, and the door the screens ask
([the app on the mesh](mesh-app-screens.md#the-terminal-and-native-builds)).

- **What it keeps.** Under the app's data folder, in `mesh`: an operation a file, as a host keeps them, and its few
  things beside them, the device key among them. Written to a file beside and renamed into place. Where the app
  has no data folder, or can't write there, the same in Native Shell's `Storage`, which is one file of at most
  5 MB rewritten at every change.
- **The device key is a file any program of the same user reads**, made with the permissions the process's
  defaults give: Native Shell's file calls set none. [The proposal above](#where-an-app-keeps-its-key-and-its-logs)
  stands, unbuilt.
- **A name is made and taken once within the app's process.** Two copies of the app over one data folder aren't
  held apart.
- **Its relays are its workspaces'.** It opens its endpoint with the relays its workspaces name, worked out from
  the logs it keeps before the endpoint opens, so it doesn't open on `relay.pikibun.com` and then again
  ([relays](../relays.md#a-workspaces-relays)).
- **It tells iroh when it comes back from the background** (Native Shell's `lifecycle()` leaving `background`):
  iOS and Android don't tell iroh that the network changed, and a phone that slept, or moved from Wi-Fi to mobile
  data, may hold connections that no longer carry anything. `MeshEndpoint.networkChanged()` passes that on to the
  module and marks every connection it holds: before its next use, each is asked a `ping`, and one that doesn't
  answer within 4 seconds is dropped and the peer dialled again. Without that, a request on such a connection
  waited out its whole time (15 seconds, 8 for a list of sessions) before the next one dialled again.

Run, on Linux: `pnpm test:mesh-native --app` starts a host with a workspace and a model that needs no key, builds
the app with the module by opening it once on its first screen, and only then asks the host for a code and drives
the app's own screens (a code that enrols a device lasts fifteen minutes, and a first build on a runner may take longer: one
run of this in CI built for sixteen, and failed on a code that had expired): it asks whose device it is, is
enrolled by the host's code, shows the workspace and the host, starts a session and shows its answer; the host's log
then lists one app, and the host keeps the session. `--target tui` does the same in a terminal host built with the
module. The workflow runs both on Linux, macOS and Windows, where it stops before the session, which a host there
doesn't start without its sandbox; what it showed on macOS and Windows is in the pull request, not here. By hand, once: the packaged terminal app, started in a terminal with that host and a data folder, wrote its
device key under `mesh/keep` there. `apps/nsh/tests/mesh-storage.test.tsx` holds `Storage`'s side to what the mesh
asks of storage; a headless test has no data folder, so the files' side ran only in that one start by hand, for
the key alone.

**The releases** (`release-app.yml`) build every package with the module: each job installs the Rust the module
pins, Linux's also GTK's and WebKitGTK's headers, Android's also Rust's two Android targets, the iPhone's also its
own. The terminal app's four hosts are built on runners of their four kinds, packed, and started on each kind before
anything is published ([the terminal app](tui.md#the-host-is-built-with-iroh)). What those jobs did is in the pull
request that added them, not here: none of it ran on this computer but the Linux x64 host and its start. No release
was made from it, so nothing signed, notarized or uploaded was built this way. The Linux package needs the C library
of the image it is built on or a newer one, so its job runs on `ubuntu-24.04`, never `ubuntu-latest`: 0.55.0 to
0.57.0 were built after `ubuntu-latest` became Ubuntu 26.04, and needed glibc 2.43 (#808). `scripts/glibc.mjs` fails
the job where a program in the package needs more than 2.39 (`LINUX_APP_GLIBC`), as the terminal app's hosts are
checked against 2.35 ([the terminal app](tui.md#the-linux-hosts-run-on-glibc-235-and-newer)).

## What Native Shell does that shaped this

- **A test file of a `--target` run isn't run by the app's host**, but by the CLI's own engine, which has no module:
  importing `pikibun-mesh` there fails. So everything the proof shows of a target happens inside the app, and the test
  file only reads its screen. Headless, a test file does run with the module (`tests/module.test.tsx`).
- **`nsh test --target` needs to listen on a port**, for its development server, and takes one path.
- **`nsh test` finds every `*.test.tsx` below an app**, and Native Shell's type check takes every file below it. So
  the proof is beside `apps/nsh` and not inside it, where the app's own tests and checks would have needed Rust.
- **A component's function runs again when a signal it read changes.** The proof's work is started outside the
  component for that.
- **In a real window a test reads only the texts on screen.** The proof's lines ran past the edge of the macOS
  runner's window, so the app shows them as one text, which is on screen as long as its first line is.

## Proposed, for the owner

- **Where the device key is kept**, and that the seed doesn't enter JavaScript
  ([above](#where-an-app-keeps-its-key-and-its-logs)).
- **That a device key must not travel in a backup**: it decides what a restored phone is.
- **That an app's endpoint asks for the whole network** (`hosts: ["*"]`), and refuses to open otherwise.
- **No port mapping in the apps**, and none of iroh's other optional features.
- **Which targets ship the module**: all the native ones, and not the web.

## Not built, not checked

- **A phone.** The proof ran in an iPhone simulator, which has its Mac's network. Nothing ran on an iPhone or an
  iPad, and nothing on Android at all: its package was built and never started, on a device or in an emulator.
  Native Shell's Android runtime comes for ARM alone (`arm64-v8a`, `armeabi-v7a`), and GitHub's runners emulate
  Android only for x86, so it would take a phone or an ARM computer with an emulator. What iroh needs of Android
  to see its networks wasn't looked into.
- **Other processors.** Linux arm64 and Windows arm64 weren't built. For macOS x64 the terminal host was
  cross-compiled on the Mac (80.3 MB) and not run.
- **Two computers, a NAT, a mobile network.** Every run was on one computer. The measurements in
  [the mesh](mesh.md#what-was-measured) are of iroh's Node.js binding, not of this module.
- **The rest of the mesh's own client.** Of `MeshClient` the proof calls `enrol`, `identity`, `sync`,
  `workspaces`, `sessions`, `start` and `view`, with what it keeps held in memory. Founding a person, a recovery
  code, invitations, removing a device, its background sync and storage that lasts didn't run in the engine, and
  `tests/mesh-client.test.ts` can't: Native Shell's bundler takes no `node:` import.
- **The app in a window, on a phone, or off Linux.** [The app itself](#the-app-itself) ran with the module headless
  and in a terminal, on Linux. It was linked into the app's macOS build only to weigh it, and that wasn't started.
- **Keeping the key or the logs in files.** The app keeps them under its data folder; one start by hand wrote the key
  there. Nothing checked that an app started again finds its person, or what a full disk or a crash between two
  files leaves.
- **A long life.** No endpoint stayed open for hours, went to sleep with a laptop or changed networks. iroh wants to
  be told of a network change where the system doesn't tell it (`Endpoint::network_change`); the module passes that
  on as `networkChanged()`, which the app calls when the IPv4 networks the module lists change, and when it comes
  back from the background. That the module lists them on a phone, and that iroh finds its paths again sooner for
  being told, wasn't tried on one; the check of connections that follows is driven in the tests with a connection
  made to go silent, on one computer.
- **Bulk transfer.** The largest thing sent was 200 KiB.
- **A release.** `release-app.yml` builds every package with the module on a pull request, unsigned. No tag was
  pushed with it: signing, notarizing, TestFlight, npm and the app's own update from an older version weren't run.
