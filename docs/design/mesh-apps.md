# The mesh's shared code, and an app's side of it

Status: built, on the branch of [the cut-over](mesh.md#the-cut-over), as part 5a of
[step 5](mesh.md#step-5-in-parts): the mesh's code that isn't a host's alone is in `packages/shared`, written against
three small interfaces for what differs by platform, and an app's side stands on it (`MeshClient`, in
`packages/client/src/mesh-client.ts`), with `tests/mesh-transport.test.ts` and `tests/mesh-client.test.ts`.
No app uses it yet: [What is left](#what-is-left) says what parts 5b to 5d add, and
[What is built](#what-is-built) how this part was checked. Where a choice here is the owner's to make, it is marked
**Proposed**.

The first half of part 5d changed three things here, all **proposed** and none settled: only a host signs where it
is reached ([Where it is reached](#where-it-is-reached)), a peer is asked on a connection it opened
([Which connection carries a request](#which-connection-carries-a-request)), and a browser's key is proven for each
connection ([A browser as a peer of the mesh](mesh-browser.md#what-a-host-accepts)). Parts 5c and the app's door
were built on what the first two replace, and were mended to them
([what it changed for the other parts](mesh-browser.md#what-it-changed-for-the-other-parts)).

Until this part, everything of the mesh but its rules was in `apps/runner/src/mesh`, written for Node.js. An app
needs most of it too, in three places: Node.js, a browser, and Native Shell's JavaScript engine.

## One implementation, three platforms

A host, an app and a browser speak one protocol, `pikibun/mesh/1`
([requests](mesh.md#what-is-built), [bodies, large answers and streams](mesh-sessions.md#requests-with-a-body-large-answers-and-streams)),
keep the same logs and judge them by the same rules. So there is one implementation of each:

| What | Where | Stands on |
|---|---|---|
| The endpoint: requests, bodies, answers in pieces, watches, every limit and time limit | `packages/shared/src/mesh-endpoint.ts` | `MeshTransport` |
| The log store: what is kept, what waits, what counts | `mesh-log-store.ts` | `LogStorage` |
| Keeping and syncing logs, codes, the operations people sign | `mesh-logs.ts` | The two above, `MeshKeep`, `DeviceSigner` |
| A device's key, signing, and the recovery code | `mesh-keys.ts` | WebCrypto |
| What a browser's key signs for a connection, and its check | `mesh-proof.ts` | WebCrypto |
| Asking a host for sessions | `mesh-asks.ts` | The endpoint |

What stays a host's, in `apps/runner/src/mesh`: answering session requests, the sessions themselves, what a host
allowed (`sessions.ts`, `runtime.ts`, `views.ts`, `answers.ts`, `allowed.ts`), the command line's way to a running
host (`control.ts`), starting and stopping (`host.ts`), and the three things a host supplies: iroh's Node.js binding
behind `MeshTransport` (`iroh.ts`), files behind `LogStorage` and `MeshKeep` (`storage.ts`), and its device key on
disk (`device-key.ts`). `HostLogs` (`logs.ts`) is the shared `MeshLogs` with a host's name and its directory.
`apps/runner/src/mesh/endpoint.ts` and `log-store.ts` are gone.

A host does what it did. Its files are where they were and in the form they had, its requests and answers are the
same bytes, and its messages the same words. The tests of steps 1, 3 and 4 pass with nothing changed in what they
assert: only how they make an endpoint, a log store and a signer.

The shared code uses nothing of Node.js, and nothing newer than what the three platforms are known to have: WebCrypto
(Ed25519, SHA-256, random bytes), `TextEncoder` and `TextDecoder`, timers and `AbortController`. A test bundles the
app's side for a browser and fails if it reaches a module of Node.js, a host's file or a package.

## What a platform supplies of iroh

`MeshTransport` (`packages/shared/src/mesh-transport.ts`) is the part of iroh the endpoint uses and nothing more: the
calls the endpoint made of the Node.js binding, with bytes as `Uint8Array` and everything else plain values. It knows
nothing of requests, JSON, logs or limits; the endpoint above it does all of that, the time limits included. That is
why it is small: a platform that supplied the endpoint itself would have to get the body's order, the pieces, the
bounds and the watch's stop right three times.

A backing is checked two ways. By one contract, `tests/helpers/mesh-transport-contract.ts`, which holds it to each
row below that can be seen from outside: `tests/mesh-transport.test.ts` runs it over iroh's Node.js binding, and a
page of [the browser's proof](mesh-browser.md#what-was-checked) over iroh in WebAssembly, so the tables say what
both do and not what was meant. And by opening the shared endpoint over it and asking a host that runs the Node.js
binding (@number0/iroh 1.2.0): what matters is that the two builds of iroh agree. Native Shell's backing isn't
run through that file: part 5c checks it with cases of its own ([its note](mesh-native.md)).

### An endpoint

`MeshTransport.open(options)` makes one, or rejects where it can't.

| Option | What it is |
|---|---|
| `secret` | 32 bytes: the Ed25519 secret key the endpoint is addressed by. Its public key is the endpoint's `key` |
| `alpn` | The one protocol the endpoint accepts and dials |
| `relays` | `"default"` for iroh's public relays, `"none"` for no relay, or the relays' addresses (`https://`, or `http://` for one without a certificate), which the endpoint above has checked. Never an empty list: the endpoint above says `"none"` |
| `bind` | Where it listens, as `address:port`, when given. A backing that can't choose (a browser) rejects it, as it rejects `"none"` for relays |
| `streams` | The most two-way streams a peer may have open towards this endpoint at once, with no one-way stream at all. For a backing that can say so before a connection's handshake, which is the only time iroh takes it in full ([below](#how-many-streams-a-peer-holds)). One that can't ignores it |

An endpoint never uses iroh's lookup service, in either direction: it doesn't publish itself, and a peer is dialled
only by an address that carries its key with its relay or its own addresses
([why](security-rationale.md#a-hosts-endpoint-in-the-mesh)). On Node.js that is `presetMinimal`.

| Member | Contract |
|---|---|
| `key` | The endpoint's public key, 32 bytes |
| `address()` | Where it is reached now: its relay's address if it has one, and its own addresses as `ip:port`. Not a promise, since it is asked often: a backing whose calls are all asynchronous keeps the last address it was told. The endpoint above drops unspecified addresses (`0.0.0.0`, `[::]`) and anything malformed |
| `watchAddress(changed)` | Calls `changed`, with nothing, each time the address may have changed. `stop()` ends that and resolves once no more calls come |
| `networkChanged()` | Optional. Tells iroh that the device's network changed (another Wi-Fi, mobile data), so that it looks for its relay and its paths again at once rather than when they time out. The app's native module has it; iroh's Node.js binding and a browser don't |
| `connect(to)` | Dials the peer with that key, at that relay and those addresses, with the endpoint's protocol, and resolves with the connection once it is established. It may take long: iroh's Node.js binding gives up on a dead address only after about 30 seconds. The caller sets the time limit and closes a connection that arrives after it |
| `accept()` | The next connection someone is opening, or `undefined` once the endpoint is closed. Any other failure rejects, and the caller asks again a second later |
| `close()` | Closes every connection and the endpoint, and resolves when that is done |

### A connection

`MeshIncoming` is a connection before its handshake: `accept()` finishes the handshake and resolves with the
connection, and `refuse()` turns it away without one, which is what an endpoint over its limit of connections does.
A dial with another protocol also arrives as one, and its `accept()` rejects.

| Member | Contract |
|---|---|
| `peer` | The other side's public key, 32 bytes, as iroh proved it. Everything a host decides starts from it |
| `limitStreams(most)` | Asks that the peer have at most `most` two-way streams open towards this side at once, and no one-way stream. Called once, in the turn a connection was accepted, before its first stream is taken. iroh applies it only once the peer has used what the handshake allowed, so the endpoint doesn't rely on it ([below](#how-many-streams-a-peer-holds)) |
| `open()` | Opens a two-way stream |
| `accept()` | The next two-way stream the peer opened, which iroh shows only once the peer has written to it. Rejects once the connection is closed |
| `path()` | The path in use: `direct`, `relay` or `unknown`, with its round trip in milliseconds where known. A browser's is always `relay`. The endpoint waits two seconds for it and then says `unknown` |
| `closed()` | Settles when the connection is closed, by either side and for whatever reason. Resolving and rejecting mean the same. The endpoint stops using a connection once it has |
| `close()` | Closes it now, with code 0 and no reason |

### How many streams a peer holds

A host answers 16 of a connection's streams at a time ([why it is bounded](security-rationale.md#a-hosts-endpoint-in-the-mesh)).
Step 1 asked iroh for that, on each connection as it was accepted, which is the only place iroh's Node.js binding
takes it. It doesn't hold there: iroh's handshake has by then allowed the peer a hundred streams, and a limit set
afterwards isn't taken back from them. Measured with the binding: against a limit of 2, and of 16, a peer opened a
hundred streams at once and all arrived. Part 5c found the reason in iroh's source, and that the same hundred holds
for one-way streams, which wasn't measured here.

So the endpoint counts for itself, on every backing: it takes a connection's next stream only while it is answering
fewer than 16 of them. The rest wait, unread and unanswered, in what iroh's flow control lets a peer send before
anyone reads, and are answered in their turn: a peer that asks for more at once than a host answers at once waits,
and isn't refused. The endpoint still asks iroh both ways, `streams` when an endpoint is made and `limitStreams`
when a connection is accepted, so that a backing which can keep a peer from opening a seventeenth does. The
Node.js binding takes `streams` and can do nothing with it. iroh in WebAssembly passes it on, and the contract has
a case for it there: a peer held to two streams waits with its third. That case failed in one run on CI and
passed in every other, for a reason nobody found ([what isn't established](mesh-browser.md#not-checked-not-built)),
so nothing may rely on it; the endpoint's own count held in every run, on both backings.

### A stream

A stream has two halves, as iroh's has. The endpoint reads one half from one place at a time and writes the other
from one place at a time, but it calls `stop` while a `read` is in flight, and `stopped` and `reset` while a `write`
is: a backing must take those together.

| Member | Contract |
|---|---|
| `send.write(bytes)` | Resolves when all of `bytes` was taken for sending, which waits where the peer reads slowly. At most 64 KiB a call. The bytes aren't kept after it resolves |
| `send.finish()` | Nothing more follows: the peer's `read` reaches the end |
| `send.reset(code)` | Abandons what was being sent: the peer's `read` rejects |
| `send.stopped()` | Settles when the peer stopped reading, read to the end, or the connection closed, and not before. A host learns from it that an asker stopped watching |
| `recv.read(most)` | The next bytes, at least one and at most `most`, or `undefined` at the end, and `undefined` again to whoever asks again. Rejects if the peer reset the stream or the connection closed |
| `recv.stop(code)` | Tells the peer to send no more. The caller never waits for it. It should take effect at once; in iroh's Node.js binding it waits behind the read in flight ([what that costs](mesh.md#what-iroh-costs)) |

The codes are 0 for a stream that is done with and 1 for one that was refused or given up on. Nothing reads them on
the other side; they are passed through so that what goes over the network is the same from every backing.

## Which connection carries a request

**Proposed**, and built in the first half of part 5d. An endpoint that asks a peer something uses, in this order:
a connection it dialled to that peer earlier and still holds; a connection that peer opened and still holds; a new
dial, to the address it was given. Until then it always dialled, and a connection carried requests one way only.

- **Why.** A browser can't be dialled, and an app signs no address
  ([Where it is reached](#where-it-is-reached)): what a host has for either goes on the connection that device
  opened, or not at all. An address with a key and nowhere to reach it is enough for that, and is refused only
  where no connection is open.
- **What it asks of every implementation.** A peer answers the streams of a connection whichever side opened it.
  The shared endpoint does. A peer written by hand that answers only on connections it accepted is asked on the one
  it dialled and never answers: the stream opens and isn't read. That is how part 5c's own client failed, until it
  answered on those too ([what it changed for the other parts](mesh-browser.md#what-it-changed-for-the-other-parts)).
- **A way to ask less**, not built: dial wherever a request carried somewhere to dial, and use the connection a
  peer opened only where there is nowhere, which is a browser and a device being told of a change.
- **A key is proven one way.** On a connection it dialled, an endpoint takes no proof of a browser's key and
  gives no nonce for one ([what a host accepts](mesh-browser.md#what-a-host-accepts), 2).

## What a platform supplies of storage

Two interfaces (`packages/shared/src/mesh-storage.ts`), because a device keeps two kinds of thing: operations, which
are many, never change and are shared with everyone who may read the log; and a few small things of its own.

**`LogStorage`** holds operations, by log and by ID, as the text the store gives it.

| Member | Contract |
|---|---|
| `logs()` | The IDs of the logs it holds anything of |
| `stamp(log)` | A text that is different whenever the log's operations are, or `undefined` where it holds none. The store reads a log again only when its stamp changed, so one call is all an unchanged log costs |
| `ids(log)` | The IDs of the operations it holds of a log |
| `read(log, id)` | One operation's text, or `undefined` |
| `write(log, id, text)` | Keeps one, whole or not at all. Writing what is there already changes nothing |
| `forget(log)` | Drops a log |

The store above checks everything it reads: an operation's ID is the hash of its content, so storage that gave back
something else would be caught, and a signature was checked when the operation arrived. The stamp is what lets two
stores share one storage without a lock, as a host and a `pikibun mesh` command share a directory, and as two tabs
of a browser share a database ([what a browser keeps](mesh-browser.md#what-a-browser-keeps)). A host's is one file
an operation, as before
([where the logs are](mesh-hosts.md#where-the-logs-are)), and its stamp is its directory's identity and modification
time. For two seconds after a change the stamp also counts the directory's operations: a file system's clock ticks
more slowly than two writes follow each other, so the time alone gave one stamp to a log before and after a write.
A test that has two stores write and read in turns failed for it one run in a few, and doesn't since.

**A reader may see a log part-way through an addition.** The store writes the operations it adds one by one, each
after the ones it names, and nothing locks a log meanwhile. So whoever reads between two writes, the same store
included, sees the log as it was at some earlier point: a workspace it keeps in which someone has no role yet,
say. Nothing waits and nothing is refused in such a state: it is what a device holds that hasn't heard the rest
yet, for the time of a few writes, and is decided from as that is ([decision 4](mesh.md#decisions)). A test slows
a storage's writes to see exactly those states. It was found through a test of this part that failed on Windows
in two runs of three, having looked the moment the workspace appeared; with a host's files slowed by 60 ms the
same happened on Linux in each of three runs. The test now waits for the role, and hasn't run on Windows since.

**`MeshKeep`** holds a device's own few things, each a text under a name: a name is letters, digits, dots, dashes
and underscores, with at most one `/`.

| Member | Contract |
|---|---|
| `read(name)` | The text, or `undefined` |
| `write(name, text)` | Sets it, whole or not at all |
| `create(name, text)` | Sets it only if nothing is there, and says whether it did. Two makers at once: one is told yes |
| `remove(name)` | Takes it away, and says whether it was there. Two takers at once: one is told yes |

The last two are why it isn't a plain map: a device makes one person however often it is started at once, and
[a code works once](mesh-hosts.md#codes) because exactly one request is told that it took the code away.

| Name | What it is |
|---|---|
| `person.json` | Which person's device this is |
| `recovery-<person>.txt` | The recovery code, on the device that made the person, until its owner has it forgotten |
| `offers/<hash>.json` | A code this device showed and nobody used yet |
| `follow.json` | Which successor of a workspace a person chose, where its first owner named two |
| `device.json` | An app's device key, where the app doesn't keep it elsewhere. A host's is beside these, not among them, with its own checks ([the device key](mesh.md#what-is-built)) |

On a host these are the files they were, in `mesh` in its state directory. Both interfaces also come held in memory
(`memoryStorage()`), for tests and for an app that is to remember nothing, and in a browser's IndexedDB
(`browserStorage()`, in `packages/mesh-wasm`). Each of the three refuses a name the others would.

One file holds all three to the tables above, `tests/helpers/mesh-storage-contract.ts`: `tests/mesh-client.test.ts`
runs it over memory and over a host's files, and a page of
[the browser's proof](mesh-browser.md#what-was-checked) over IndexedDB. It includes eight makers and eight takers
of one name at once, twelve times over.

**A host's files told more than one taker yes**, in CI: on Windows two of eight, and later on macOS in one round of
twelve, where one file was taken away by eight callers at once. Why the file system does that isn't known. Taking
a file away by renaming it first was tried on Windows and was worse, four of eight, and was taken back. A host now
takes its turns itself: making and taking away one name wait for each other within its process (`FileKeep` in
`apps/runner/src/mesh/storage.ts`), and the case runs on every platform, where it was skipped on Windows. That it
holds on Windows and macOS is CI's to show; it passes on Linux, as it did before. Two processes over one directory
(two `pikibun mesh` commands at once while no host runs: with one running, a command acts through it) still rely
on the file system, and weren't tried.

## The device key's signing

A device signs operations with its key, and the same key is the secret its endpoint is opened with. The shared code
takes them apart, and asks a platform for one thing more:

- **`DeviceSigner`**: the device's public key, and `sign(message)`, which gives an Ed25519 signature of exactly
  those bytes. An operation is signed through it (`signOperation` takes such a function, or a WebCrypto key as
  before), and checked against the key the operation names before it is kept, so a signer that signs with another
  key signs nothing.
- **The endpoint's secret**: 32 bytes, given to the transport.
- **`MeshKeys`**: `publicKey(secret)`, the public key of a 32-byte secret. WebCrypto's, unless the platform supplies
  another.

For a host and an app the signer's key and the endpoint's secret are one key. They are separate so that a key which
can't be read out can still sign: a key a Rust module keeps, or a browser's key that can't be exported, which signs
the key a page connects with ([decision 10](mesh.md#decisions)).

- **`DeviceProver`** is a signer that also signs that statement, `prove(challenge)`. An endpoint given one
  (`prover`) is opened with another key, proves the prover's on every connection it dials before it asks anything,
  and accepts no connection. A host then takes the prover's key for the asking device
  ([what a host accepts](mesh-browser.md#what-a-host-accepts), proposed). Only a browser has one.

`MeshKeys` is there because WebCrypto can't be counted on to work a public key out. Part 5c measured Native Shell's
engine: a private key imported from its 32 bytes signs there, but can't be exported, which is how a public key is
read from one. So the shared code asks for a public key only where nothing else knows it:

- **An app's own key is never worked out.** It is made by WebCrypto as a pair, whose two halves are kept together,
  and when it is read again its public half is checked against the key iroh says the endpoint has: iroh works that
  out on every platform. A signer is also tried once before it is used, by checking its signature of random bytes
  against the key it names.
- **A recovery key is.** Its secret comes from the recovery code and nothing else holds its public half before a
  person is founded with it. Founding a person, and signing with a recovery code, ask `MeshKeys`; on Native Shell
  the app is to pass its Rust module's.

The recovery code is the same on every platform: 32 letters and digits whose SHA-256, after a version line, is the
seed of the recovery key ([whose device a host is](mesh-hosts.md#whose-device-a-host-is)).

## An app's side

`MeshClient.open({ transport, storage, name })` is a device of kind `app`: it opens an endpoint, keeps logs, and
asks hosts for what only they have. It is what the app's screens are to call in part 5d.

### What it keeps

- **Its key.** Made the first time it is opened and kept in `device.json` of its `MeshKeep`, unless the platform
  hands it a secret it keeps better itself.
- **Its person's log, its workspaces' logs, and the logs of the people in them**, in its `LogStorage`: a
  workspace's operations can't be judged without their authors' logs
  ([what a host keeps](mesh-hosts.md#what-a-host-keeps)). The same store, so the same rule: only operations that
  count.
- **Nothing of a session.** A session's conversation is on its host.

### Whose device it is

- **Nobody's, until someone says.** **Proposed.** A host makes a person the first time it starts, so that it works
  with no question asked. An app asks first: `enrol(code)` makes it a device of the person whose device showed the
  code, and `found()` makes a new person with the app as its first device. An app that made a person by itself
  would make one, with a recovery code nobody saw, on every phone that is about to be enrolled.
- **`found()` gives the recovery code once**, and keeps it until `forgetRecoveryCode()`, as a host does: it
  [can't be added later](mesh-log.md#a-persons-log), so the app has to show it. `recover(code, person, address)`
  enrols the app with that code, from the log any host of one of the person's workspaces keeps.
- **Enrolling fetches the person's workspaces** from the device that showed the code, so that the first screen
  after it has something to show, and so does coming back by a recovery code, from the host it was given. A host
  answers `kept` with the workspaces it keeps: all of them to one of its own person's devices, to any other device
  those whose log it would give that device, and a refusal where that is none. **Proposed**, since it changes
  what others read: until the first half of part 5d a host answered only its own person's devices, so a device that
  came back through the host of another member of its workspaces found none of them. After that `sync()` does, as
  on a host: three seconds after it is opened and every five minutes,
  unless it is opened with `background: false`; and two seconds after it joined or founded a workspace, or its
  address changed ([why](#where-it-is-reached)).
- **A browser's key through the same client** (`kind: "browser"`, with `device`, its prover): it is enrolled by a
  code that says it enrols a browser, for the seven days the enrolling device writes, and founds no person, shows
  no code, hands no workspace over and isn't enrolled by a recovery code
  ([what limits it](mesh-browser.md#what-else-limits-a-browsers-key-proposed)). `openBrowserPeer`, in
  `packages/mesh-wasm`, opens it with a browser's key, storage and transport.

### What it answers

An app is a peer, so it answers ([decision 11](mesh.md#decisions)):

- **The logs' requests**, by the rules [a host follows](mesh-hosts.md#who-is-given-a-log), from the same code. A
  host that admits the app's person to a workspace fetches that person's log from the app, and peers fetch what
  the app signed from it.
- **Codes it showed.** `enrolCode()` and `invite(workspace, role)` show a code, and the app answers for it while it
  is open ([decision 5](mesh.md#decisions): any device enrols another). The code carries where the app is reached
  then, which nothing else does. `enrolCode("browser")` shows one that enrols a browser and nothing else, and the
  plain one enrols no browser ([why](mesh-browser.md#what-a-host-accepts)).
- **No request for a session.** It keeps none, and says so.

### Where it is reached

**Proposed**, and built in the first half of part 5d: only a host signs where it is reached into its person's log.
An app and a browser sign no address, and a person's log lists none for them whatever they sign
([A person's log](mesh-log.md#a-persons-log)). Part 5a had every device sign one, as
[decision 9](mesh.md#decisions) says of devices, and proposed this as the alternative; it is the owner's to
choose between them.

- **Why.** Everyone a person shares a workspace with read which relay their phone used, and iroh's public relays
  are named by region. A host that synced waited up to 30 seconds for each app that wasn't open, and apps are
  closed most of the time. A phone that moved between relays signed each move into a log that holds 8,192
  operations and has no successor. And a browser has nothing to sign: its endpoint's key is another at every page
  load.
- **How an app is still reached.** By the code it shows, which carries its address; by the address each
  `log-changed` and `join` it sends carries; and on any connection it holds open
  ([which connection carries a request](#which-connection-carries-a-request)).

How changes still arrive promptly, in both directions:

| A change | How it travels |
|---|---|
| An app signs one | It tells the hosts its logs list, at once, as before. Each fetches it from the app, on the connection the app opened to say so |
| A host signs one | It tells the hosts the log's people list, as before, and every device that asked it for that log on a connection still open, on that connection |
| A host fetches one, from a host or from a device | It passes it on to the devices that asked it for that log on a connection still open, but the one it came from |
| An app signed one while no host was in reach | It stays with the app. At its next sync the app tells each host it syncs with which logs differ there, and that host fetches them from it |

- **An open app holds a connection to its hosts**, which is what the second row needs. A sync opens them: to up to
  eight of its own person's hosts, and to up to eight hosts of each of its workspaces' people. A host notes, for
  each connection, the logs it was asked for there, 1,024 at most. Every thirty seconds the app looks whether one
  of the hosts it synced with is still connected, and syncs again if none is.
- **Whom a host tells.** It notes a log for a connection only where it answered for that log there, which is
  decided as [any request for a log](mesh-hosts.md#who-is-given-a-log) is, and a browser's connection is told only
  while its proof holds. It doesn't decide again before it tells: a device removed since learns that the log
  changed, by the log's ID, and is refused when it asks for it.
- **One of a person's own devices is believed about a log the host doesn't keep.** **Proposed.** A host told of a
  change by anyone else fetches only logs it keeps already. Told by one of its own person's devices, a proven
  browser included, it fetches whatever was named, and the logs of that workspace's people: that is how a person's
  host learns of a workspace their phone joined.

What it costs:

- **A host holds a connection for every app and page that is open and synced with it.** An endpoint accepts 64
  at once and turns the next away. What an idle connection costs a host and a phone wasn't measured, nor how long
  one lasts with nothing sent on it.
- **A closed app hears nothing, and neither does one that lost its connections**, until it syncs: at most thirty
  seconds on for the second, by a check no test ran.
- **A person with no host that is on has no lasting path between their own devices.** Two apps of one person find
  each other through a host: their own, or one of a workspace they share with someone who has one. Without one,
  the app that showed a code tells the app it enrolled for as long as that one connection lasts, and nothing goes
  the other way. Before, each dialled the other at the address it had signed. Derived from the code; no test has a
  person with two apps and no host.
- **Nobody dials an app to ask.** A host that missed an app's `log-changed`, because it was off, gets what the app
  signed only when the app next syncs with it, or from another host that has it.

A screen learns of any of it through `onChange`, as before.

### What it asks

| The app wants | It reads or asks |
|---|---|
| Who it is, and its devices | Its person's log (`identity()`) |
| Its workspaces, their members and roles, a setting | Its logs (`workspaces()`, `members()`, `setting()`) |
| A workspace's hosts | Its logs: the devices of kind `host` of everyone with a role, with where each signed it is reached (`hosts()`) |
| The sessions of a workspace | Each of those hosts (`sessions()`): what it keeps, whether it takes sessions from this person, and with which models |
| To start a session, act on one, watch one | The session's host (`start()`, `act()`, `watch()`, `view()`) |
| To change something | It signs the operation itself and tells the peers that are up: a name, a workspace, an invitation, a role, a setting, a hand-over, a device's removal |

- **A workspace's hosts are asked one by one**, eight seconds each at most and all at once, and each is listed as
  `listed`, `refused` (with what it said), `unreachable` or `unaddressed`. Which hosts take whose sessions is
  [an offer in the workspace's log](mesh-offers.md#a-shared-host), which the app reads too; what a host offers
  (its models, whether it is up) is only the host's to say.
- **The session list waits two seconds for a host, not eight.** A host that hasn't answered by then is listed as it
  last answered, or left out where it never has, and the list doesn't wait for it: one host that is off, which an
  ask waits eight seconds for, held back the sessions of a host on the same LAN that answered in milliseconds,
  each time the app opened and every other time it asked again. When the late answer comes, the screens are told
  to ask again (`onSessions` of the door), and so they are when a host says its sessions changed
  ([`sessions-changed`](mesh-sessions.md#what-a-request-names)).
- **Host lists wait two seconds for a host too, and ask every workspace at once.** `GET /api/connectors`, a
  workspace's connectors and its models waited the whole eight seconds for each host, one workspace after another,
  so one host that was off held Machines back eight seconds for each workspace it served, and New session's
  host picker eight. A host that hasn't answered by then is shown as it last answered, or, where it never has,
  as `asking` ("Checking…", not online yet), and the next poll shows its answer. The models list names such hosts
  (`asking`); New session keeps offering them with the models they last answered, asks again every two seconds
  while one is asked, and keeps no list on the device that some host was still being asked for. A host that refused
  what an older one doesn't know is asked for it again ten minutes later, in case it was updated
  ([how](mesh-sessions.md#asking-an-older-host)).
- **A host list asks again every two seconds while a host in it is Checking, and doesn't wait on a description.**
  The models list did, but the host list it is shown with asked every ten seconds, so New session said "Checking"
  and its host picker, like Machines, waited up to ten seconds for a host that had long answered. Every
  host list (New session's, Machines, a workspace's hosts) now asks again every two seconds while one of
  its hosts is `asking`. A list also waited for each of one's own hosts to describe itself (its config, models,
  hardware) after the two seconds for its sessions, up to four more for a host that is off: the description is now
  asked for at the same time as the sessions, and a host list waits for it no longer than the same two seconds,
  showing a host that hasn't answered by then as it last described itself (or as its sessions answer said, where
  its last description failed or there was none). A host that is still `asking` in one workspace but answered in
  another is shown with that answer in `GET /api/connectors`.
- **A host found unreachable is asked again once it is reached.** The door kept a host's `unreachable` answer
  thirty seconds, and nothing told the session list when the host came back: at start, before the connection to a host
  was up, its sessions stayed out of the list for up to a minute (the list's poll could land just inside those thirty
  seconds), while Machines showed the host online from its description. Now such an answer is kept 20 seconds
  at most, and no longer once this device reaches the host (`reaches` of the endpoint), which it didn't when it
  asked; a change of the logs (a host's new address) drops it too. A host that answers again after it didn't, to any
  list (the hosts page's, the models'), tells the session list to ask again, as a late answer does. A late answer
  is marked late on the ask itself, so one that a write's `forget` dropped from the door still tells the list; an
  older answer never replaces a newer one; and a host whose ask fails outright is shown as it last answered rather than
  emptying its workspace's list.
- **A change of network is told, and doesn't empty the list.** Once a phone moved from Wi-Fi to mobile data, nothing
  told iroh, so asks went out on paths that no longer existed: each waited its eight seconds, the host's answer
  became `unreachable`, which replaced the sessions the app last saw it list, and it wasn't asked again for 20
  seconds. The app now reads its own IPv4 networks (`networks()` of the native module) every two seconds while it
  is in the foreground, and when they change it tells the door (`networkChanged`), which tells the endpoint, so iroh
  looks for its paths again at once, drops every answer it held, so each host is asked again rather than waited on,
  and tells the session list to ask. For 30 seconds after that, and for any ask that was out when the network
  changed, a host that can't be reached is listed as it last answered rather than as `unreachable`, and isn't held
  away, so the next list asks it again; a host that still doesn't answer after that is `unreachable`, as before.
  A browser reads no networks, so nothing changes there.
- **Coming back from the background is a change of network too.** A phone that slept may hold connections that no
  longer carry anything though its networks read the same, so the app tells the door the same way whenever
  `lifecycle()` leaves `background`, at once rather than at the next read of its networks.
- **A connection held across a change of network is checked before it is used.** Opening a stream on a QUIC
  connection that died silently succeeds, so a request on it waited out its whole time before the next one dialled
  again. `MeshEndpoint.networkChanged()` marks every connection it holds (but loopback ones); before its next use
  each is asked a `ping`, once for however many requests wait on it, and one that doesn't answer within 4 seconds is
  dropped and the peer dialled again within the same request.
- **The session list asks for active sessions only.** Its request names `active`, and a host answers with the
  sessions that aren't archived, their titles and status, and only a count of the archived ones it left out
  (`archived`). The app asks for a workspace's archived sessions once Show archived is on for it, or for every
  workspace's while a search is typed, in the session list or the command palette, so a search still finds them (`GET /api/sessions?archived=<workspace>,…`, or
  `all`). A session's conversation is never in the list: it is fetched when the session is opened. A host from
  before `active` refuses it as a request it doesn't know (400): the door asks it again without, leaves out the
  archived ones itself, and asks that host so from then on.
- **The app keeps its last lists on the device.** The sessions, the workspaces and the host and model lists are
  kept, as their last answer, in the app's storage (`pikibun.keptLists`, `apps/nsh/src/lib/kept-lists.ts`: 24 lists
  and 1.5 MB at most, rewritten only when one changed) with the person they are for. When the app opens, it shows
  them at once while it asks the hosts again, and replaces them with what they answer. Another person's are never
  shown, and they are removed when the device's person changes or signs out.
- **The door keeps what each host last answered, across restarts.** Those kept lists alone didn't hold after a
  restart: the door had settled nothing yet, so its first answer held only the hosts that answered within the quick
  wait, and replaced the kept list with that, until the others answered or for good where they never did. So the door
  keeps, beside the device's other files (`seen-hosts.json` in what the device keeps, through `MeshClient`'s storage:
  the app's data folder, or IndexedDB in a browser), each host's last settled answer to the active session list of
  each workspace (its sessions' titles and records, its models and whether it was listed, refused or unreachable) and
  the last path the app reached it by (direct or relayed, the network, the address). After a restart they are what
  it settled before, as if it had asked a moment ago: used while the host is asked again, a fresh answer replacing
  them, and a late one telling the session list. The hosts page shows a host so with the path it last had until a
  live one replaces it. What changes from moment to moment is left out (a session's activity, a path's round trip),
  as are the archived lists; what is kept is read strictly (a session as a host's answer is), dropped after 30 days
  and held to 1 MB, newest first. Its times are kept to the day, so it is written, a second after a change at most,
  only when an answer or a path changed or a day turned (a path in use is kept fresh so), not each time a host
  answers the same; a write that failed is tried again at the next change.
- **What the door keeps is its person's alone.** It holds its answers and paths, in memory and in the file, for one
  person, and the file names that person. Like the kept lists, they are removed when the device's person changes or
  signs out: `setAuth` (`apps/nsh/src/lib/auth.ts`) then runs `clearDrafts`, and with it what each store registered
  with `onClearDrafts`, and the app's mesh (`apps/nsh/src/lib/mesh.ts`) registers there to tell the door to forget
  (`MeshDoor.forget()`, through the page's `mesh.forget` in a browser). The door then empties what it holds in
  memory and removes the file. It does the same itself when it reads another person, or nobody, than the one it
  holds for, so what it settled for one person is neither shown nor written as another's even where nothing told
  it: a device removed from one person and enrolled as another without a restart wrote the last person's answers
  under the new person's name before (#726). An answer that arrives for the last person after that is dropped. A
  file kept for another person is ignored and removed when read, and so is one of an earlier version (version 1,
  the file before #726), since an app of that version could have written one person's answers under another's
  name. File operations take turns, so a write that was under way when the door forgot can't bring the file back.
  **Not done**: one kept session list. The app's kept lists and the door's file keep the same lists in two layers,
  with different limits (24 lists and 1.5 MB with no age; 1 MB and 30 days); serving the session list from one of
  them alone is left for later.
- **The app keeps a session it opened for an hour.** A session's view (its latest page of transcript, its queue
  and approvals) and its record are kept with when its host last confirmed them: each view the host sends, and the
  moment the watch ends, the app goes to the background or the session is closed while the watch was live, so the
  hour counts from when the host was last seen, not from the last change. They are kept in memory for the 8
  sessions opened last, and on the device (`apps/nsh/src/lib/kept-sessions.ts`) on the roomiest shelf the app has
  (`kept-shelves.ts`):
  - **Files** under the app's data folder, `kept-sessions/<session>.json`, one per session, each written whole to a
    temporary file and renamed over the last (`nsh.json` grants the folder). Where the folder can be made and
    written, as the mesh's own files are chosen ([Native Shell's backing](mesh-native.md)): the desktops, and the
    phones if Native Shell lets them, which wasn't tried.
  - **IndexedDB** on the web, a database of its own (`pikibun-kept-sessions`), through the page's host
    (`page.kept.ids`, `read`, `write` and `remove` in `apps/nsh/web/host.js`), as the app's code runs where it can't
    reach the browser's storage.
  - **`Storage`** elsewhere, a key per session (`pikibun.keptSession.<session>`).

  The first two keep the 20 sessions confirmed last, 50 MB in all and 8 MiB each (Native Shell writes at most 8 MiB
  at once). `Storage` keeps 6, a million bytes in all: Native Shell gives every app 5 MB of it, a constant of its
  own (`QUOTA` in `crates/nsh-core/src/storage.rs`) that nothing in the app can raise, shared with the kept lists and,
  where an app has no data folder, its logs, and its native backing holds it all in memory and rewrites one file
  for each change. A view larger than its shelf takes is kept in memory only. Whichever shelf, a small index stays
  in `Storage` (`pikibun.keptSessions`): the person, the shelf, and each session's time, size and a hash, so a
  view that didn't change isn't written again when only its time does. When the index is first read, whatever the
  shelf holds that it doesn't name (left by an earlier person, a copy past its hour, a write cut short) is removed,
  and so are copies in `Storage` once another shelf is used. Copies are written at most every 5 seconds while a
  session streams, and at once when the app goes to the background. A
  session opened while its host or the network can't be reached shows that copy instead of "Unable to open
  session": as it was, with a **Kept copy** badge and a banner that says how long ago the host confirmed it; the
  next view the host sends replaces it. A copy older than an hour, or stamped more than a minute ahead of the
  device's clock, is never shown, and is dropped from storage when the app next reads or writes it. The host
  still decides who may read a session: a 401, 403 or 404 forgets the copy at once, in memory and in storage, and
  like the lists, copies are another person's to nobody else and removed when the device's person changes or
  signs out. `liveTiming.keptMs` in `packages/client/src/live-session.ts` is the hour.
- **The app chooses a session's ID**, from 128 random bits, so that asking twice starts one session
  ([what a request names](mesh-sessions.md#what-a-request-names)).
- **`view()` keeps a session's view current**: it applies what the host says changed, and where that doesn't fit
  the view it holds, asks again for the whole view; the third misfit running is an error. It ends when the host
  ends the watch or the app stops it. Connecting again after a failure is the caller's.
- **Nothing is decided on the app.** A host decides every request from its own logs
  ([how](mesh-sessions.md#how-a-host-decides)). The app computes the same state from the same operations, which is
  for showing what a person may do, never for allowing it.

## What it doesn't protect against

- **Whoever reads an app's storage is the device.** The key is in it, readable, unless the platform keeps it
  elsewhere, and so is the recovery code on the device that made the person, until it is forgotten there. Native
  Shell has no Keychain or Keystore storage yet ([its README](../../apps/nsh/README.md)).
- **Hosts wait for hosts that are off.** A host that syncs tries up to eight of a log's hosts in turn and waits up
  to 30 seconds for each that doesn't answer; a change is told to all at once and waits 8. Not measured, and
  nothing shortens it. While apps signed where they were reached, they were waited for as well, closed as they
  mostly are; [they no longer do](#where-it-is-reached).
- **A host that moves between relays signs its address each time**, into a log that
  [holds 8,192 operations and has no successor](mesh-log.md#what-it-doesnt-protect-against).
- **A device that holds a connection to a host is told when a log changed**, by the log's ID, for as long as the
  connection lasts, [even once it may no longer read that log](#where-it-is-reached).
- **An app that was removed keeps the logs it had.** It is given nothing signed after, as a removed host isn't
  ([who is given a log](mesh-hosts.md#who-is-given-a-log)).
- **An app keeps the transcripts it showed on the device for up to an hour**, in its data folder, the browser's
  IndexedDB or its storage, readable by whoever reads those, as its key is. A copy past its hour stays on the device until the app next opens; a person removed from a workspace keeps
  reading a copy taken before, on a device that can't reach the host, until the hour is up.
- **A peer may open streams that nobody reads**, up to what iroh's handshake allows: the two-way ones beyond the
  16 being answered, and one-way ones, which the endpoint never takes. What they hold is what iroh's flow control
  lets a peer send unread, which wasn't measured. Only a backing that sets `streams` before the handshake keeps a
  peer from opening them, and iroh's Node.js binding has no way to.

## What is built

- **The three interfaces**, and iroh's Node.js binding, files and memory behind them.
- **The endpoint, the log store and the keeping of logs** in `packages/shared`, used by hosts and by the app's side
  alike.
- **`MeshClient`**: everything under [An app's side](#an-apps-side).

Checked by `tests/mesh-transport.test.ts` and `tests/mesh-client.test.ts`, in Node.js, between a client and hosts on
one computer with no relay, on Linux; CI's `platforms` job runs them on macOS and Windows too, but for the one that
starts a session, which is skipped on Windows with [the others that do](mesh-sessions.md#what-is-built). What was
checked: an app makes its key, is nobody's until a host's code enrols it, is given its person's workspaces with
that, is told of a host's change as it is made, signs for its person, and keeps all of it when it is closed and
opened; a removed app learns of it and signs nothing that counts; an app founds a person and a workspace, admits a
host's person by a code it answers itself, changes their role and a setting, and gives a workspace's log to its
members' devices only; a second app comes back by the recovery code; a browser's key is enrolled for seven days and
enrols nothing; an app joins a workspace by a host's code and leaves it; it lists a workspace's hosts, tells one
that isn't there from one that serves no sessions, starts a session, sends it messages, follows its view by what
changed, and is cut off when its person is removed. An app whose platform works out no public key is enrolled and
signs, and is asked for one only to found a person or to sign with a recovery code. The storage's two forms behave
alike, and two stores over one storage see each other's operations, however soon one writes after the other. A host
asked 40 things at once on one connection answers 16 at a time, and all of them. Each of seventeen checks was
removed in turn to see a test fail for it; so was the count in a host's stamp, for which the test fails one run in
a few.

Not checked here: Native Shell's engine, two computers. The measurements in [the mesh](mesh.md#what-was-measured)
are what is known about the network.

The first half of part 5d added, on the same code:

- **A browser's backings**: iroh in WebAssembly behind `MeshTransport`, held to the contract the Node.js binding
  is; IndexedDB behind `LogStorage` and `MeshKeep`, held to the contract files and memory are; and a key that
  can't be exported behind `DeviceProver`.
- **`MeshClient` in a page**, with nothing of it written again: [the browser's proof](mesh-browser.md#what-was-checked)
  runs it in Chromium 157 and Chrome 158 against a host, through a relay.
- **The endpoint's half of a browser's key**, and requests on a connection whichever side opened it.
- **Who signs an address, and how the others hear** ([Where it is reached](#where-it-is-reached)).

Its tests are `tests/mesh-browser.test.ts` and what it added to `tests/mesh-client.test.ts`,
`tests/mesh-sessions.test.ts`, `tests/user-log.test.ts` and `tests/workspace-log.test.ts`; what they cover, and what
nothing covers, is in [the browser's note](mesh-browser.md#what-was-checked). Of what this note describes, no test
ran: the thirty-second check of an app's connections, a sync after an address changed or a workspace was founded,
the sync that repeats, a host at its sixty-four connections, and a person with two apps and no host.

## What is left

- **The choices the first half of part 5d leaves the owner**
  ([what the owner is asked](mesh-browser.md#what-the-owner-is-asked)).
- **Native Shell's backings** are part 5c's ([its note](mesh-native.md)).
- **Two processes taking one kept file** at once, which two `pikibun mesh` commands over one state directory are
  while no host runs: a process takes its own turns ([above](#what-a-platform-supplies-of-storage)), and across
  processes the file system is relied on, which is what failed within one on Windows and macOS.
- **Staying connected**: connecting a watch again after a failure, and reading while a host is away. `view()`
  takes the view it is to start from, so the screen's cache can hand it one.
- **Leaving a device**: a device removes itself in its person's log (`removeDevice`), but nothing forgets its key
  and its logs afterwards, and nothing makes a removed device a new key before it is enrolled again
  ([why it should](mesh-log.md#what-it-doesnt-protect-against)).
- What the app's own note lists ([not checked, not built](mesh-app-screens.md#not-checked-not-built)).
