# The mesh's shared code, and an app's side of it

Status: built, on the branch of [the cut-over](mesh.md#the-cut-over), as part 5a of
[step 5](mesh.md#step-5-in-parts): the mesh's code that isn't a host's alone is in `packages/shared`, written against
three small interfaces for what differs by platform, and an app's side stands on it (`MeshClient`, in
`packages/client/src/mesh-client.ts`), with `tests/mesh-transport.test.ts` and `tests/mesh-client.test.ts`.
No app uses it yet: [What is left](#what-is-left) says what parts 5b to 5d add, and
[What is built](#what-is-built) how this part was checked. Where a choice here is the owner's to make, it is marked
**Proposed**.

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

A backing is checked by opening the shared endpoint over it and asking a host that runs the Node.js binding
(@number0/iroh 1.2.0), not by talking to itself: what matters is that the two builds of iroh agree.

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
when a connection is accepted, so that a backing which can keep a peer from opening a seventeenth does.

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

`tests/mesh-transport.test.ts` holds iroh's Node.js binding to each row above that can be seen from outside, so the
table says what a host does and not what was meant.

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
of a browser will share a database. A host's is one file an operation, as before
([where the logs are](mesh-hosts.md#where-the-logs-are)), and its stamp is its directory's identity and modification
time. For two seconds after a change the stamp also counts the directory's operations: a file system's clock ticks
more slowly than two writes follow each other, so the time alone gave one stamp to a log before and after a write.
A test that has two stores write and read in turns failed for it one run in a few, and doesn't since.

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
(`memoryStorage()`), for tests and for an app that is to remember nothing.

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
the key a page connects with ([decision 10](mesh.md#decisions)). How a host then learns that such a connection is
the browser's is part 5b's; nothing here decides it.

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
  after it has something to show. After that `sync()` does, as on a host: three seconds after it is opened and
  every five minutes, unless it is opened with `background: false`.
- **A browser's key through the same client** (`kind: "browser"`): it is enrolled by a code, for the seven days the
  enrolling device writes, and founds no person, shows no code and isn't enrolled by a recovery code. That much of
  [decision 10](mesh.md#decisions) follows from the rules. The key itself is part 5b's.

### What it answers

An app is a peer, so it answers ([decision 11](mesh.md#decisions)):

- **The logs' requests**, by the rules [a host follows](mesh-hosts.md#who-is-given-a-log), from the same code. A
  host that admits the app's person to a workspace fetches that person's log from the app, and peers fetch what
  the app signed from it.
- **Codes it showed.** `enrolCode()` and `invite(workspace, role)` show a code, and the app answers for it while it
  is open ([decision 5](mesh.md#decisions): any device enrols another).
- **No request for a session.** It keeps none, and says so.

### Where it is reached

An app signs where it is reached into its person's log, as every device does
([decision 9](mesh.md#decisions)): its relay, or its own addresses where it has no relay. **Proposed**, since it
decides what others read: everyone the person shares a workspace with reads which relay their phone uses, and
iroh's public relays are named by region.

- **What it buys.** A host tells the app of a change as it is made, and the app's screens change with it
  (`onChange`).
- **What it costs** is under [What it doesn't protect against](#what-it-doesnt-protect-against).
- **The alternative** is an app that signs no address. It would still be reached by the codes it shows and by the
  address each of its requests carries, and would learn of others' changes only when it next syncs.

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
  `listed`, `refused` (with what it said), `unreachable` or `unaddressed`. Which hosts take whose sessions isn't in
  a log until [step 6](mesh-sessions.md#how-a-host-decides), so there is nothing else to read it from.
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
- **Hosts wait for apps that aren't open.** An app's address stays in its person's log while the app is closed.
  A host that syncs tries up to eight of a log's devices in turn and waits up to 30 seconds for each that doesn't
  answer; a change is told to all at once and waits 8. That was so for a host that is off, and apps are closed far
  more of the time. Not measured, and nothing shortens it.
- **A device that moves between relays signs its address each time**, into a log that
  [holds 8,192 operations and has no successor](mesh-log.md#what-it-doesnt-protect-against). A phone does that more
  often than a host.
- **An app that was removed keeps the logs it had.** It is given nothing signed after, as a removed host isn't
  ([who is given a log](mesh-hosts.md#who-is-given-a-log)).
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

Not checked here: a browser, Native Shell's engine, two computers, a relay. Part 5b ran `MeshClient` in a page over
its transport once, by hand, with its logs in memory: it was enrolled by a code, listed a workspace's sessions,
started one and followed its view ([its note](mesh-browser.md#not-checked-not-built)). The measurements in
[the mesh](mesh.md#what-was-measured) are what is known about the network.

## What is left

- **The backings.** A browser's `MeshTransport` is built ([A browser as a peer of the mesh](mesh-browser.md)); it
  carries a copy of the interface from before `streams`, and its proof a client of its own, and both are to become
  the shared ones. Native Shell's is part 5c. Nobody has written `LogStorage` and `MeshKeep` for either (IndexedDB;
  whatever Native Shell gives). A browser's key that can't be exported is designed there, and the host's half of
  it isn't built: it changes what `peer` means to a host.
- **The app itself** (5d). No screen calls `MeshClient`, and `packages/client/src/index.ts` doesn't export it, so
  that the app's bundle is what it was. The app still signs in to a Pikibun server and asks its HTTP API.
- **Staying connected**: connecting a watch again after a failure, and reading while a host is away. `view()`
  takes the view it is to start from, so the screen's cache can hand it one.
- **A link in place of a code**, which opens the app. A code is text.
- **Leaving a device**: a device removes itself in its person's log (`removeDevice`), but nothing forgets its key
  and its logs afterwards, and nothing makes a removed device a new key before it is enrolled again
  ([why it should](mesh-log.md#what-it-doesnt-protect-against)).
- **A person's private preferences**, and their backup ([not built](mesh-hosts.md#not-built)).
- **What a session's record holds beyond its actions**, and everything a session needs a credential for
  ([not built](mesh-sessions.md#not-built)).
