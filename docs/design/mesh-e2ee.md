# End-to-end encryption in the mesh: an evaluation

Status: an evaluation of the cut-over's branch as it is, with what it would take to close each gap. Gap 1 is closed
as far as a browser allows, by [signed web builds](mesh-web-signed.md); nothing else here is built. Where a choice
is the owner's to make, it is marked **Proposed**.

## What "end to end" can mean for Pikibun

The ends of a conversation with a session are the devices of the people who use it and **the host that runs it**. A
host has to read a session to run it: its agent, its model calls and its tools work on the prompts and files in the
clear, so nothing can be encrypted from the host itself, and whoever runs a host sees every session on it
([Hosts](../hosts.md#sharing-a-host) says so). The model provider sees what the host sends it, as it would for Pi in
a terminal.

So for Pikibun end to end means: **between a person's device and a host, and between two hosts, nothing in the
middle reads or changes what is said**: not a relay, not a network, not a push service, not a storage provider,
not the account service, and not whoever serves the web page. Measured against that, most of the mesh is end to end
already, by its design ([decision 9](mesh.md#decisions)); the gaps are at its edges.

## What is end to end today

| What travels or is kept | How it is protected | Who else learns what |
|---|---|---|
| Everything between a device and a host, and between two hosts: session requests, views and watches, logs, codes, credentials passed between trusted hosts, a session's parcel when it moves, lent MCP calls and document reads, credentials serving another host | iroh's QUIC connections (TLS 1.3), each end authenticated by its Ed25519 device key, which iroh proves (`apps/runner/src/mesh/iroh.ts`, `packages/shared/src/mesh-transport.ts`) | A relay forwards packets it can't read or change, and learns who talks to whom, from which address, when and how much ([relays](../relays.md)). Directly connected peers on a LAN or tailnet involve no relay |
| A browser's connection to a host | The same iroh, in WebAssembly, over a WebSocket to a relay ([mesh-browser.md](mesh-browser.md#relays-a-browser-can-use)) | A browser has no direct path, so a relay always carries it and always learns the metadata |
| A person's backup: recovery code, logs, private preferences | Sealed on the device with a passphrase: AES-256-GCM under PBKDF2-HMAC-SHA-256, 600,000 rounds (`packages/shared/src/mesh-backup.ts`) | The account service that keeps it reads its header alone, and can guess passphrases offline |
| The web page's code, once a browser keeps a signed build | The release key's signature over a manifest of every file, which the service worker checks before it keeps and serves them ([signed web builds](mesh-web-signed.md)) | The site that serves the page can't change it quietly; it can replace the service worker, which the page then reports |
| Web Push to a browser | Encrypted by the person's own host for that browser ([RFC 8291](https://www.rfc-editor.org/rfc/rfc8291), `apps/runner/src/mesh/web-push.ts`) | The push service learns when and how much, not what |
| The logs of people and workspaces | Signed, not encrypted: they hold no secret by rule ([mesh-log.md](mesh-log.md)) | Every member's devices keep the workspace's; carried over iroh, so nobody else |

Two properties come with iroh's TLS 1.3 and need nothing of Pikibun: forward secrecy, as each connection's keys are
agreed afresh, and no certificate authority: a peer is its key, which the logs name.

## Where it isn't, worst first

1. **Whoever serves the web page.** A page runs whatever script it was served with, and that script signs with the
   browser's key while it is open ([what that comes to](mesh-browser.md#what-whoever-serves-the-page-can-do)): it
   reads all its person may read, and signs what an admin may. Everything else in the mesh is end to end except
   against the page's origin, which is the end. The native apps don't have this hole: their code is the installed
   app's.
   **Built** ([signed web builds](mesh-web-signed.md)): the release signs each web build's manifest with the
   release key, and a service worker keeps a browser to the signed build it first took, serving the page and every
   file of the app from what it checked, and refusing a build that is unsigned, signed otherwise or older. What a
   browser doesn't allow is what is left: a first visit is trust on first use, Shift-reload bypasses the worker, and
   the site can always replace the worker itself, whose code then has the key at once (measured: 15 to 17 ms after the
   browser fetched it). The page the kept worker served sees that, stops signing and tells its person to remove the
   browser; from the next load the site's page is back. So a site that turns hostile can no longer change the page
   quietly, but it can still act as the browser for as long as its worker runs. Short of a browser's help, a host can
   serve the page itself, which makes the host's person the one to trust, as they are already for its sessions.
2. **A session's backups with a storage provider.** A host keeps the backups of its person's sessions in its own
   state, in a folder, or in an S3 bucket (`apps/runner/src/mesh/backups.ts`), as the parcel itself: the conversation
   and the files in the clear. A bucket's provider, or whoever reads that folder, reads every backed-up session.
   **Proposed**: seal each backup on the host before it is written, AES-256-GCM under a key of its own, which is
   wrapped with a backup key that the person's trusted hosts pass to each other as they do credentials, so that any
   of them restores it and the provider holds ciphertext. The digest a parcel is named by then covers the sealed
   bytes. Sessions moved host to host need nothing: their parcel already travels over iroh.
3. **Relays learn who talks to whom.** By default hosts and apps use iroh's public relays, run by its makers. They
   read nothing, but learn the graph of a team's devices, their addresses and their activity. A private relay
   (`relay.pikibun.com`, or `pikibun connect --serve-relay`) narrows that to whoever runs it. **Proposed**: let a
   person choose the relays from the app too, and have the app say which relay carries a connection where it is a
   public one, as the Hosts page already says where it is direct.
4. **Tunnels are public by design.** The tunnel tool puts a session's server online through a Cloudflare quick
   tunnel, which ends TLS at Cloudflare: Cloudflare and whoever has the link reach it. **Proposed**: a members-only
   kind, carried over iroh to the app of whoever opens it, for servers that aren't meant for the internet.
5. **What a lending host sees.** A member who lends a workspace an MCP server or a document source, or lets their
   tokens serve their sessions on another host, runs those calls on their own host, which reads their arguments and
   answers. That is the lender's host acting as an end, as the session's host does; encryption can't change it. The
   app should say so where it offers them.
6. **At rest on hosts and devices.** Sessions' databases and worktrees, the logs, the credentials and the device
   key are plain files that only their user may read (`0600` in `0700` directories). A stolen or imaged disk reads
   them all. **Proposed**: say in [Hosts](../hosts.md) that a host's disk should be encrypted (FileVault, BitLocker,
   LUKS), and have `pikibun connect` say when it can tell it isn't; keep the device key and the tokens in the
   operating system's keychain where there is one (Keychain on macOS, DPAPI on Windows, the Secret Service on
   Linux). The Secure Enclave can't hold an Ed25519 key, which iroh needs, so a keychain is as far as it goes.
7. **Exports** of a session or a workspace are plain files, which a person keeps
   ([mesh-exports.md](mesh-exports.md)). That is their purpose; the pages that make them should say so.

## What not to try

- **Encrypting a session from its host.** It would take the host's computation inside a trusted execution
  environment (AMD SEV-SNP, Intel TDX), attested to the people who use it, and a model that runs there or a provider
  that attests too. Nothing a team runs on its own machines has that; the trust Pikibun asks for is choosing whose
  host runs a session, which the app shows for each one.
- **Group encryption of the logs (MLS and the like).** A workspace's log is given only to its members' devices,
  over iroh, and every one of their hosts must read it to decide requests. Encrypting it for the members again would
  protect it from nobody who doesn't have it already: a removed member keeps what they had either way.

## Summary

The mesh is end to end between devices and hosts, and between hosts: iroh authenticates each end by the key the logs
name and encrypts everything between them, a relay included, and the account service, the push services and the
relays hold only what they can't read. What it trusts, by its design, is the host that runs a session and the
person who lends a host a credential or a server. The gaps worth closing are where data leaves that circle in the
clear: the web page's script (1), backups with a storage provider (2), and, as metadata only, the public relays (3).
In that order, (1) and (2) are each a part of their own, (3) is mostly the app's screens, and (4) to (7) are
choices to state. (1) is built as far as a browser lets it be: what is left of it is the site's power to replace
the service worker, which the page can only report.
