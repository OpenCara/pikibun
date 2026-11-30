# The mesh's shared code, and an app's side of it

Status: being built, on the branch of [the cut-over](mesh.md#the-cut-over), as part 5a of
[step 5](mesh.md#step-5-in-parts). This first version holds only the interface the three backings of iroh are written
to (`packages/shared/src/mesh-transport.ts`), so that the browser's (5b) and Native Shell's (5c) can start. The rest
of the note follows with the code.

## What a platform supplies of iroh

A host, an app and a browser speak one protocol, `pikibun/mesh/1`
([requests](mesh.md#what-is-built), [bodies, large answers and streams](mesh-sessions.md#requests-with-a-body-large-answers-and-streams)),
from one implementation. What differs is how each reaches iroh: its Node.js binding on a host, a WebAssembly build in
a browser, a Rust module in the Native Shell app. `MeshTransport` is that part and nothing more: the calls the
endpoint made of the Node.js binding, with bytes as `Uint8Array` and everything else plain values. It knows nothing of
requests, JSON, logs or limits; the endpoint above it does all of that, the time limits included.

A backing is checked by opening the shared endpoint over it and asking a host that runs the Node.js binding
(@number0/iroh 1.2.0), not by talking to itself: what matters is that the two builds of iroh agree.

### An endpoint

`MeshTransport.open(options)` makes one, or rejects where it can't.

| Option | What it is |
|---|---|
| `secret` | 32 bytes: the Ed25519 secret key the endpoint is addressed by. Its public key is the endpoint's `key` |
| `alpn` | The one protocol the endpoint accepts and dials |
| `relays` | `"default"` for iroh's public relays, `"none"` for no relay, or the relays' addresses (`https://`, or `http://` for one without a certificate), which the endpoint above has checked |
| `bind` | Where it listens, as `address:port`, when given. A backing that can't choose (a browser) rejects it, as it rejects `"none"` for relays |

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

| Member | Contract |
|---|---|
| `peer` | The other side's public key, 32 bytes, as iroh proved it. Everything a host decides starts from it |
| `limitStreams(most)` | From now on the peer may have at most `most` two-way streams open towards this side at once, and no one-way stream. Called once, in the turn a connection was accepted, before its first stream is taken |
| `open()` | Opens a two-way stream |
| `accept()` | The next two-way stream the peer opened. Rejects once the connection is closed |
| `path()` | The path in use: `direct`, `relay` or `unknown`, with its round trip in milliseconds where known. A browser's is always `relay` |
| `closed()` | Settles when the connection is closed, by either side and for whatever reason. Resolving and rejecting mean the same |
| `close()` | Closes it now, with code 0 and no reason |

### A stream

A stream has two halves, as iroh's has. The endpoint reads one half from one place at a time and writes the other
from one place at a time, but it calls `stop` while a `read` is in flight, and `stopped` and `reset` while a `write`
is: a backing must take those together.

| Member | Contract |
|---|---|
| `send.write(bytes)` | Resolves when all of `bytes` was taken for sending, which waits where the peer reads slowly. At most 64 KiB a call. The bytes aren't kept after it resolves |
| `send.finish()` | Nothing more follows: the peer's `read` reaches the end |
| `send.reset(code)` | Abandons what was being sent: the peer's `read` rejects |
| `send.stopped()` | Settles when the peer stopped reading, read to the end, or the connection closed. A host learns from it that an asker stopped watching |
| `recv.read(most)` | The next bytes, at least one and at most `most`, or `undefined` at the end. Rejects if the peer reset the stream or the connection closed |
| `recv.stop(code)` | Tells the peer to send no more. The caller never waits for it. It should take effect at once; in iroh's Node.js binding it waits behind the read in flight ([what that costs](mesh.md#what-iroh-costs)) |

The codes are 0 for a stream that is done with and 1 for one that was refused or given up on. Nothing reads them on
the other side; they are passed through so that what goes over the network is the same from every backing.
