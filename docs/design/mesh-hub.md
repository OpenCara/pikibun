# The hub: an always-on peer that browsers and apps reach over HTTPS

Status: **proposed**. Nothing here is built. It is a design for the owner to confirm, change or turn down, with the
choices that are theirs gathered under [Decisions for the owner](#decisions-for-the-owner).

What was asked: a central server of Pikibun that acts as a peer and/or a host of the mesh, and gives browsers access
and mobile and desktop apps an API.

The mesh removed the Pikibun server on purpose ([the mesh](mesh.md)), and several things went with it, or never
came back, because they need something that is always on and has a public address. Today that list is: pushes to the
phone apps, incoming webhooks, OAuth redirects that can't come back to a loopback address, share pages for readers
whose browser can't run the WebAssembly peer, a session's history while its host is off, and clients that can't open
an iroh endpoint at all (scripts, CI, older browsers, networks that allow only HTTPS)
([open questions](mesh.md#open-questions), [the phone apps](mesh-notifications.md#the-phone-apps),
[webhooks](mesh-brought-back.md#incoming-webhooks)). The hub is one program for all of them. It keeps the mesh's
rules: it is a peer and not an authority, and nothing stops when it is down.

```text
                        HTTPS / WebSocket                         iroh (pikibun/mesh/1)
 browser (no WASM) ─┐                       ┌────────── hub ──────────┐
 phone, desktop app ├──────────────────────▶│ edge   gateway   host?  │◀──────▶ members' hosts
 script, CI, Zapier ┘   APNs / FCM ◀────────│ (no keys) (delegate     │◀──────▶ apps and browsers
 GitHub, Sentry ───── webhooks ────────────▶│          keys)          │         that are peers
 OAuth providers ──── redirects ───────────▶└─────────────────────────┘
```

## What it isn't

The [console](mesh-console.md) set the pattern, and the hub keeps to it:

1. **Hosts never ask it who may do what.** A host decides every request from its own copy of the logs, as it does
   now ([decisions 1 and 4](mesh.md#decisions)). The hub gets no special standing in any log or rule.
2. **Everything it does in the mesh is signed by a device key in someone's log**, and judged by hosts as that
   device's would be. Where it acts for no one (forwarding a webhook, say), it asks only what a host already answers
   for any device, enrolled or not.
3. **Nothing stops when it is down.** Peers keep reaching each other directly or through their relays. Only what the
   hub adds stops: HTTPS clients, pushes, webhooks and the hub's cached history.
4. **No secret enters it** that decision 6 keeps on its owner's hosts: model credentials, Git and document tokens,
   MCP sign-ins and recovery codes stay where they are. The only keys it holds are its own and, for the people who
   ask for it, a limited device key each ([the gateway](#role-2-the-gateway)).
5. **Each person chooses whether it acts for them.** Nobody is put on a hub by a workspace, an owner or the hub's
   operator. A person who never uses one loses nothing they have today.

The other shape considered was a server that hosts consult, as Tailscale's coordination server and the old Pikibun
server were. That reverses [the cut-over](mesh.md#the-cut-over), and is left out for the same reasons.

## Three roles in one program

The hub is `apps/server` grown: it already serves the web app's signed build, signs people in (GitHub, passwords,
the native apps' codes), keeps the encrypted backups of [decision 13](mesh.md#decisions), and runs a `MeshClient` as
the console. Each role below is off unless its operator turns it on, so a team can run only the parts it trusts.

| Role | What it does | Whose keys it holds | Built on |
|---|---|---|---|
| [Edge](#role-1-the-edge) | Serves the web page; runs a relay; acts as a push gateway, a webhook receiver, an OAuth redirect address and a share page, forwarding each to the host it is for | Its own endpoint key only | The account service, [`--serve-relay`](mesh-relays.md), the hosts' Web Push, [share links](mesh-brought-back.md#phase-8-read-only-share-links) |
| [Gateway](#role-2-the-gateway) | Serves the app's own API over HTTPS and WebSocket to browsers, apps and scripts, for the people who enrolled it | One limited device key per person who asked | `createMeshDoor` in `packages/client/src/mesh-api.ts`, the `browser` device kind |
| [Host](#role-3-the-host) | Runs `pikibun connect` beside it: always-on sessions, a workspace's home, schedules and backups | Its person's host key, as any host | `apps/runner`, unchanged |

## Role 1: the edge

The edge carries things between the internet and hosts and reads none of it unless said below. It dials hosts with
its own endpoint key, which no log lists, so it can ask only what a host answers for any device.

### The web page and a relay

As today: the signed web build, `mesh.json`, and the headers the build needs ([the web app](../self-hosting.md#the-web-app)).
With a public address and a certificate the same machine runs iroh's relay with address discovery, which is what
browsers and phones on mobile networks rely on ([relays](mesh-relays.md)). Nothing changes here but where it is
packaged ([deployment](#deployment)).

### A push gateway for the phone apps

Nothing pushes to the Pikibun app on a phone while it is closed, because pushes need the app publisher's APNs or FCM
credentials, which no host should hold ([the phone apps](mesh-notifications.md#the-phone-apps)). The proposal needs
no new request between hosts and the hub. The hub speaks Web Push:

- **The app registers like a browser.** It makes a P-256 key pair and an auth secret of its own (RFC 8291), and asks
  the hub for a subscription address, `https://<hub>/push/<id>`, which the hub ties to the phone's APNs or FCM
  token. It then registers that address with its person's hosts exactly as a browser registers its push service's
  (`POST /api/notifications/devices`, kind `web`).
- **Hosts send as they do now.** A host encrypts the notification for the app's key (`aes128gcm`) and signs it with
  its own VAPID key. The hub can't read it.
- **The hub forwards the ciphertext** to APNs (a `mutable-content` alert, with the ciphertext in the payload) or FCM (a
  data message). The app decrypts it on the phone: a Notification Service Extension on iOS, which the app doesn't
  have yet, and the FCM service on Android, where the app has no push module yet.
- **What hosts change**: their allowlist of push services (`pushServiceHosts` in `apps/runner/src/mesh/web-push.ts`)
  takes the hub's origin. **Proposed**: a person-log setting, `notifications.gateways`, that names the push gateways
  the person's devices use, signed by one of their full devices; a host sends to a gateway only where the
  subscription's person names it. That stops another member from pointing pushes at a server of their choosing.
- **Who holds the publisher's key.** Only the project can push to the app it publishes in the stores. So the project
  runs one gateway, `push.pikibun.com`, which holds its APNs and FCM credentials. A hub run by a team either forwards
  the ciphertext there, with the project's gateway learning which phone is told and when but not what, or holds the
  credentials of an app it builds itself.

### Incoming webhooks

An outside service (a forge, CI, a monitor, Zapier) tells a session something happened
([what they are for](mesh-brought-back.md#incoming-webhooks)). The hub is the
["relay that forwards HTTP"](mesh-notifications.md#incoming-webhooks-proposed) of the options listed there:

- **The host makes the hook.** A session's owner makes it on the session's host, which keeps it: what it starts or
  messages, as whom (its maker, with a Read-only message unless they chose more), and a secret. The host gives back
  `https://<hub>/hooks/<host device>/<hook id>`.
- **The hub forwards; the host decides.** On a POST the hub checks only the size (1 MiB at most) and its rate limits
  (per hook and per source address), and forwards the body and headers to the host as a new request, `hook`, which
  any device may send. The host checks the HMAC-SHA-256 signature (GitHub's `X-Hub-Signature-256`, or the hook's own
  header) before anything else. The hub answers 202 once the host took it, 503 while the host is off, and keeps
  nothing.
- **What it reads**: each request's body, which it carries in the clear, as any HTTP receiver does.

### OAuth redirects

[Phase 9](mesh-brought-back.md#phase-9-oauth-that-comes-back-to-the-host-for-document-providers) brings a sign-in
back to `http://127.0.0.1:38421/callback` on the host. That fails for a provider that takes no loopback address
(Tencent Docs), and leaves a person to paste the address by hand when their browser isn't on the host. The hub gives
those providers `https://<hub>/oauth/callback`:

- the host puts its own address and a nonce in `state`, and always uses PKCE;
- the hub forwards the query string to that host, as a new request `oauth-callback` that any device may send, and the
  host takes it only for a nonce it is waiting on;
- the hub sees the authorization code, which is no use without the verifier, kept on the host. A provider that takes
  no PKCE is left out, so the hub never holds anything that signs in.

### Share pages for any browser

[Read-only share links](mesh-brought-back.md#phase-8-read-only-share-links) need a browser that runs the WebAssembly
peer. **Optional**: the hub renders the same view as HTML, asking the host `share` with the link's secret as any
device may, for readers whose browser can't. It then reads what it shows, as whoever serves the page already can
([decision 10](mesh.md#decisions)). A link's owner chooses whether it may be rendered so.

## Role 2: the gateway

The gateway is what makes the hub a peer for someone: it holds a device key for a person who asked, runs the app's
own mesh client for them, and serves the app's API over HTTPS. Browsers then need no WebAssembly and no relay, phones
need no open connection, and scripts need nothing but `curl`.

### Whose key: a delegate, enrolled as a browser

- **One key per person**, made on the hub and enrolled into that person's log by a code from one of their devices
  (**Settings › Profile › Enrol a device**, or `pikibun mesh enrol --browser`), pasted on the hub's page after the
  person signed in there. That also links the hub's account to the person, which the console still lacks
  ([not built, 3](mesh-console.md#not-built)): one account, one person.
- **Enrolled as `browser`**, the mesh's limited kind, and not as a new one. A person's log has no successor and a
  log's rules don't change ([decision 12](mesh.md#decisions)), so a new device kind would be refused by every host
  that doesn't know it, and no existing person could ever use it. A `browser` enrolment already gives what a
  delegate needs ([what limits it](mesh-browser.md#what-else-limits-a-browsers-key-proposed),
  [in the log](mesh-log.md#a-browsers-key-proposed)):
  - it enrols no device, shows no code, founds no person and names no successor;
  - in a workspace's log it counts as an admin at most, so a hub can never appoint, change or remove an owner or an
    admin, nor hand a workspace over;
  - it has an end (`until`), after which the person's hosts remove it;
  - it proves itself on each connection by signing a host's nonce, for fifteen minutes at most, so its endpoint
    key can be any key, which matters for [scale](#how-many-people-one-hub-serves);
  - any full device of the person removes it at any time.
- **Its end.** **Proposed**: thirty days, renewed by the person's app when it is opened, which signs the enrolment
  again with a later end. To check first: whether the rules take a second enrolment of a key that is still enrolled.
  A delegate whose person opens no app for thirty days ends, and is enrolled again by a code.
- **It says that it is a hub.** **Proposed**: the person's full device that enrols it also signs a setting,
  `hubs.<device>`, with the hub's origin. The app lists it under Devices as "the hub at …", hosts note when a request
  came through one, and a workspace's owners can refuse hubs ([below](#what-a-workspace-decides)). A key that isn't
  declared still works as any browser does: the setting is for honest hubs and their people, not a barrier against
  dishonest ones.

### What it keeps for each person

| Kept | Why | How |
|---|---|---|
| The delegate key | To sign proofs | Sealed with a key-encryption key from the environment or a KMS, never written plain |
| Their logs and their workspaces' logs | What `MeshClient` keeps on any app | As the console keeps its own, under `MESH_DIR/people/<person>` |
| The door's caches (`seen-hosts.json`, held answers) | Fast answers and the session list while hosts are slow | As an app keeps them; cleared with the person ([#726](https://github.com/OpenCara/pikibun/issues/726)) |
| Session views they followed | History while a host is off | **Opt-in**, sealed, kept 30 days; served marked as "as of" |
| Push registrations, API tokens, an audit of what it did | The API | Rows in the account service's database |

### The API: the app's own, over HTTP

The app's screens already talk to the mesh through one function, `Api = (path, options) => Promise<T>`
(`packages/client/src/api.ts`), which `createMeshDoor` answers in-process, with 179 routes such as
`GET /api/workspaces/:workspace/sessions`, plus `follow` for a session's live view and `onSessions` for list changes.
The gateway runs one door per person and serves it over HTTP:

- **The same routes, at the same paths.** `ANY /api/...` → the person's `door.api(path, { method, body })`. A thin
  `httpDoor(origin, token)` in `packages/client` (a `fetch` wrapper) gives the app the same `Api`, so the web, native
  and terminal builds switch between "this device is the peer" and "through a hub" with no screen changed. The hub's
  own routes live under `/api/hub/`, the account service's stay where they are, and a test checks that the door's
  route table and the hub's are disjoint.
- **Live data over one WebSocket**, `GET /api/hub/stream`: the client subscribes to a session's view (the door's
  `FollowedView` frames, from its `follow`), to list changes, to the notification feed and to log changes, and
  cancels each by its ID. One socket carries many subscriptions, and a dropped one resumes from the last frame
  (`follow`'s `from`).
- **Uploads and media** stream through as the door takes them today, with the same limits.
- **Errors** keep the door's `ApiError` codes, so `host_unreachable` and `refused` mean what they do now.

Two audiences, two promises:

- **The app's routes are internal.** They move with the app. A client sends its version (`X-Pikibun-App`), and the
  hub refuses a major version it doesn't serve rather than misread it.
- **A public API, `/api/v1/`, is small and stable**, for scripts, CI and integrations: list workspaces and sessions;
  start a session (with repositories and a model, or `auto`); send a message; read and follow a view; archive; list
  notifications; make and revoke webhooks. It is described by an OpenAPI document generated from the
  [request schemas](request-schemas.md), and each route is the door's underneath.

### Signing in and tokens

- **Browsers**: the account service's cookie sign-in, as now.
- **Apps and the terminal**: the OAuth 2.0 device authorization grant (RFC 8628), on the account service's existing
  native codes (`/api/auth/native/*`, app codes). An access token lasts an hour; a refresh token lasts thirty days,
  rotates on each use and is bound to the client it was given to. Each is listed, named and revoked under
  **Settings › Hub › Signed-in apps**.
- **Scripts and CI**: personal access tokens, shown once and kept hashed, with an end and scopes.
- **Scopes narrow; roles decide.** `read` (lists, views, side asks), `write` (sessions and messages) and `manage`
  (workspace settings, still an admin's at most). The hub refuses what a token's scope doesn't cover before it asks
  any host; hosts then decide by the person's role, as for any device. A token never does more than its person.

### How many people one hub serves

A proof holds one connection, and a host takes 64 connections at once and 4 from one peer
([requests](mesh.md#what-is-built)). So:

- **At first, one endpoint per active person**, opened lazily and closed after ten minutes idle, each proving its
  person's delegate key. That is the browser's own pattern, and needs nothing new from hosts. It fits a team of tens
  on one hub. It also means a hub holds a connection to a team host for every member active through it, and a busy
  team host could reach its 64.
- **Later, proposed: many people on one connection.** A request may carry a proof of its own (`as`: a delegate key
  and its signature over the connection's nonce), so one hub endpoint serves everyone it acts for. That is a change
  to `pikibun/mesh/1`, which every host has to learn, and is only worth making once one endpoint per person is
  measured to be too many.

### What a workspace decides

Its owners and admins can set `hubs.allowed` in the workspace's log: unset (any hub), a list of origins, or `none`.
Hosts refuse requests from a delegate key whose person declared it for a hub that isn't listed. It binds only hubs
that are declared ([above](#whose-key-a-delegate-enrolled-as-a-browser)), which is what a workspace can know.

## Role 3: the host

The hub's machine is usually the one computer of a team that is always on, has a public address, and has room. It can
run `pikibun connect` as well, in a process or container of its own (the sandbox needs privileges the HTTP server
must not have). It is then an ordinary host, which nothing about the hub changes:

- **Sessions that outlive laptops.** Members start sessions on it where its person offered it and an owner or admin
  accepted ([sharing a host](../hosts.md#sharing-a-host)), on the models Pi is signed in to there.
- **The workspace's home**: its database, its memory, its schedules' clock and its backups
  ([phases 3 and 4](mesh-brought-back.md#phase-3-a-workspaces-database-with-its-memory-in-it)), which want a host
  that is on.
- **Whose host it is.** Its operator's, by default. **Proposed** for a team: a person founded for the service (for
  example, "Acme's server"), whose recovery code the workspace's owners keep and whose other devices are theirs. The
  host's sessions still run as their owners; what the host's person decides is which workspaces it is offered to,
  and its models.

## How each client reaches Pikibun

| Client | Today | With a hub |
|---|---|---|
| Browser, recent | A peer through WebAssembly and a relay, with a key that expires in seven days | Either that, or through the gateway with a cookie: no WebAssembly, no relay, nothing lost when Safari drops the site's storage |
| Browser, older or locked down | Can't | Through the gateway |
| Phone app | A peer while open; told nothing while closed | A peer while open, its data going directly to hosts; **pushes through the gateway** while closed; the hub's cached session list at cold start |
| Desktop app, terminal | A peer | A peer; the gateway where UDP is blocked |
| Script, CI, Zapier | Can't | The public API with a personal access token |
| GitHub, Sentry, any webhook | Can't | The edge's `/hooks/` |

**Proposed**: native apps stay peers first and use the hub for what only it can do (pushes, cold start, a network
that allows only HTTPS), so a hub's operator sees as little as each person's choice allows. On the hub's own origin,
the web page asks on first visit whether this browser is to be a peer or go through the hub.

## Deployment

One `docker compose` file, each service optional:

- `hub`: `apps/server`, with `HUB_EDGE`, `HUB_GATEWAY` and `MESH_CONSOLE`, its database (SQLite or Postgres) and
  `MESH_DIR` on a volume, and `HUB_KEY` (or a KMS key) that seals the delegate keys.
- `host`: `pikibun connect` with Pi signed in, its state on a volume of its own.
- `relay`: iroh's relay with address discovery.
- A reverse proxy for TLS, which forwards WebSocket upgrades and keeps them open.

## What it costs, and what it doesn't protect against

- **A gateway's operator can act as each person who enrolled it**, within a browser's limits, until that person
  removes it: they read every session those people read and send what they may send. That is the old server's trust,
  taken back one person at a time, which is why it is opt-in, limited, ended by time and listed on every device.
- **Whoever holds the hub's sealing key holds every delegate key.** A stolen hub is ended by its people removing
  their delegates from any full device; each host stops honouring one when it syncs
  ([decision 4](mesh.md#decisions)), not before.
- **The edge reads what it carries in the clear**: webhook bodies, OAuth codes (useless without PKCE's verifier) and
  rendered share pages. It reads no push and no relayed traffic.
- **The push gateway learns which phone is told and when**, and the project's gateway learns that for every hub that
  forwards to it.
- **A hub is a single place many people depend on**, though not a single point of failure: when it is down, peers
  still work and only its conveniences stop.
- **Cached history is a copy.** Removing a member from a workspace doesn't remove what a hub cached for them before
  it heard; the cache keeps to its 30 days.

## Phases

Each phase is useful alone, and none needs the next.

1. **The gateway, for one team.** A delegate enrolled as a browser; one door per person, one endpoint each; the app's
   routes over HTTP and the WebSocket stream; cookie sign-in; `httpDoor` in the web build, with the first-visit
   choice. Needs nothing from hosts.
2. **Apps and scripts.** The device authorization grant, refresh and personal access tokens, scopes, the
   **Signed-in apps** page; `httpDoor` in the native and terminal builds; the public `/api/v1/` and its OpenAPI.
3. **The edge's forwarding.** `hook` and `oauth-callback` on hosts, `/hooks/` and `/oauth/callback` on the hub, and
   the optional rendered share page.
4. **Pushes.** `notifications.gateways` in the person's log and the hosts' allowlist; `/push/` on the hub; APNs and FCM
   forwarding; the iOS Notification Service Extension and Android's push module; `push.pikibun.com`.
5. **The host beside it and the compose file**, with the service person for teams.
6. **Later, where measured to be needed**: the session-view cache, `hubs.allowed`, and many people on one connection.

## Decisions for the owner

1. **Whether the gateway exists at all**: a person's key held by a server, even limited and opt-in, is what the
   cut-over moved away from. Without it the hub is the edge and the host, which hold no person's key.
2. **The delegate as a `browser` enrolment**, with its limits, rather than a new device kind that no existing person
   could use. And its end: thirty days, renewed by the person's app.
3. **The project runs a hub** at `pikibun.com`, or only `push.pikibun.com` and the relay, leaving gateways to teams
   that run their own.
4. **Pushes through a Web Push gateway** with ciphertext only, the person's log naming the gateways their hosts may
   send to.
5. **Webhooks and OAuth redirects forwarded by the edge**, as new requests that any device may send and the host
   checks.
6. **Whether a hub may cache session views**, and whether a workspace may refuse hubs (`hubs.allowed`).
7. **Two APIs**: the app's routes as an internal API that moves with the app, and a small stable `/api/v1/`.

## Not built, and to check first

All of it. Before phase 1: whether the rules take a renewed enrolment of a key that is still enrolled; what an iroh
endpoint costs in memory and sockets on a server, to know how many people one hub serves before connections need
sharing; and whether `createMeshDoor` holds anything that assumes a single person per process besides its client
(module-level state, files under one directory).
