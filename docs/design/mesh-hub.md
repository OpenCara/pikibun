# The hub: an always-on peer that browsers and apps reach over HTTPS

Status: **the direction is decided** ([Decisions](#decisions)), and the server's half of phase 1, the push gateway,
is built ([Built](#built)). The phases are in the order the owner chose ([Phases](#phases)), each in a pull request of
its own. Three things this design stood on were checked
before any phase started ([What was checked](#what-was-checked)).

What was asked: a central server of Pikibun that acts as a peer and/or a host of the mesh, and gives browsers access
and mobile and desktop apps an API.

The mesh removed the Pikibun server on purpose ([the mesh](mesh.md)), and several things went with it, or never
came back, because they need something that is always on and has a public address. Today that list is: pushes to the
phone apps, incoming webhooks, OAuth redirects that can't come back to a loopback address, share pages for readers
whose browser can't run the WebAssembly peer, and clients that can't open an iroh endpoint at all (scripts, CI, older
browsers, networks that allow only HTTPS) ([open questions](mesh.md#open-questions),
[the phone apps](mesh-notifications.md#the-phone-apps), [webhooks](mesh-brought-back.md#incoming-webhooks)). The hub
is one program for all of them. It keeps the mesh's rules: it is a peer and not an authority, and nothing stops when
it is down.

```text
                        HTTPS / WebSocket                         iroh (pikibun/mesh/1)
 browser (no WASM) ─┐                       ┌────────── hub ──────────┐
 phone, desktop app ├──────────────────────▶│ edge   gateway   host?  │◀──────▶ members' hosts
 script, CI, agents ┘   APNs / FCM ◀────────│ (no keys) (delegate     │◀──────▶ apps and browsers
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
   hub adds stops: HTTPS clients, pushes and webhooks.
4. **No secret enters it** that [decision 6](mesh.md#decisions) keeps on its owner's hosts: model credentials, Git and
   document tokens, MCP sign-ins and recovery codes stay where they are. What it holds is its own: its endpoint key;
   where it is a push gateway, the app publisher's APNs and FCM credentials
   ([the push gateway](#the-push-gateway-for-the-phone-apps)); and where it is a gateway, a limited device key for
   each person who asked for one, sealed by a key of its own, `HUB_KEY` or a KMS's ([the gateway](#role-2-the-gateway)).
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
| [Edge](#role-1-the-edge) | Serves the web page; runs a relay; is a push gateway, a webhook receiver, an OAuth redirect address and a share page, forwarding each to where it is for | Its own endpoint key, and the push providers' credentials where it is the project's | The account service, [`--serve-relay`](mesh-relays.md), the hosts' Web Push, [share links](mesh-brought-back.md#phase-8-read-only-share-links) |
| [Gateway](#role-2-the-gateway) | Serves the app's own API over HTTPS and WebSocket to browsers, apps and scripts, for the people who enrolled it | One limited device key per person who asked | `createMeshDoor` in `packages/client/src/mesh-api.ts`, the `browser` device kind |
| [Host](#role-3-the-host) | Runs `pikibun connect` beside it: always-on sessions, a workspace's home, schedules and backups | Its person's host key, as any host | `apps/runner`, unchanged |

**Who runs what** ([decision 3](#decisions)): the project runs the push gateway at `push.pikibun.com` and the relay at
`relay.pikibun.com`, and may run the edge's forwarding of webhooks and OAuth redirects. **The project runs no
gateway**: a gateway at `pikibun.com` would bring back the old server's trust for everyone who used it. A team that
wants one runs its own, where its operator is someone the team already trusts.

## Role 1: the edge

The edge carries things between the internet and hosts and reads none of it unless said below. It dials hosts with
its own endpoint key, which no log lists, so it can ask only what a host answers for any device.

### The web page and a relay

As today: the signed web build, `mesh.json`, and the headers the build needs ([the web app](../self-hosting.md#the-web-app)).
With a public address and a certificate the same machine runs iroh's relay with address discovery, which is what
browsers and phones on mobile networks rely on ([relays](mesh-relays.md)). Nothing changes here but where it is
packaged ([deployment](#deployment)).

### The push gateway for the phone apps

Nothing pushes to the Pikibun app on a phone while it is closed, because pushes need the app publisher's APNs or FCM
credentials, which no host should hold ([the phone apps](mesh-notifications.md#the-phone-apps)). The push gateway
needs no new request between hosts: it speaks Web Push, which hosts already send
([Web Push](mesh-notifications.md#web-push)).

- **The app subscribes like a browser.** It makes a P-256 key pair and an auth secret of its own (RFC 8291), keeps the
  private half where its notification extension can read it, and reads the VAPID key of the host it subscribes with
  (`GET /api/notifications/config`). It asks the gateway for a subscription with its APNs or FCM token and that VAPID
  key (`POST /push/subscriptions`), and gets back an address, `https://push.pikibun.com/push/<id>`, where `<id>` is
  32 random bytes. It then keeps that subscription on its host exactly as a browser does
  (`POST /api/notifications/devices`, kind `web`).
- **The app subscribes again each time it opens** with notifications on, as a browser does
  ([Web Push](mesh-notifications.md#web-push)). It reads its host's VAPID key again, asks the gateway again with the
  same token and key, which answers 200 with the same address and renews it (`seen_at`), and keeps that address with
  its host again, which keeps the ID it gave. Where nothing was lost these two requests change nothing, and they are
  what keeps a phone in use from the 30-day prune. Where its host no longer lists the ID the app saved, the gateway's
  answer says why. The same address (200) means the gateway still has it, so the subscription was removed from another
  device: the app turns notifications off, as a browser does, and removes the gateway's subscription too
  (`DELETE /push/<id>`). A new address (201) means the gateway had forgotten the old one (and said so to the host at
  its next push), or the phone's token changed: the app keeps the new address with its host and stays on. Turning
  notifications off on the phone removes the subscription from its host and from the gateway.
- **Hosts send as they do now.** Only a person's own hosts push to their devices, and only to a subscription one of
  their devices made, so no other member can point a person's pushes anywhere. A host encrypts the notification for
  the app's key (`aes128gcm`) and signs the request with its own VAPID key. The gateway can't read it.
- **The gateway checks the sender as a push service does.** A push is taken only with a VAPID signature (ES256, its
  audience the gateway's origin, an expiry within 24 hours) by the key the subscription was made with. So an address
  that leaks can't be used to spam a phone. It is also limited in size (the providers take 4 KiB) and rate, per
  subscription.
- **It forwards the ciphertext** to APNs (an alert with `mutable-content`, the ciphertext in the payload) or FCM (a
  data message), and answers 201. Where the provider says the token is gone it forgets the subscription and answers
  410.
- **Only the gateway says that a subscription is gone, in one of two ways** ([#778](https://github.com/OpenCara/pikibun/issues/778)):
  410, or 404 with `code: "no_subscription"` (it has no such subscription: removed, or pruned). A host forgets a
  gateway's subscription on those two alone (`pushSubscriptionGone` in `apps/runner/src/mesh/web-push.ts`), for an
  endpoint on one of its gateways (`pushGateways()`), and takes any other answer as a push that failed, keeping the
  subscription for the next one: a 5xx, a 429, and a 404 without that code. A gateway's name can answer such a 404
  for reasons that say nothing of the phone: a proxy's own page during a deployment, a server of an earlier release,
  another upstream. A server whose push gateway is off (`HUB_PUSH` unset, the default) answers every `/push/` route
  503, `push_gateway_off`, never 404 or 410, so a deployment that loses the variable stops pushes while it lasts and
  loses no subscription. A browser's push service is read as before: its 404 and its 410 both mean the subscription
  is gone, since neither is ever a matter of its configuration. Without this, every host that pushed while a gateway
  was off would have dropped every phone it pushed to for good, and nothing would have told the phones.
- **The phone decrypts it**: a Notification Service Extension on iOS, which the app doesn't have yet, and a
  messaging service on Android, where the app has no push module yet. **Both start early** ([decision 8](#decisions)): they are
  native work, and the extension waits on App Store review.
- **What hosts change**: their allowlist of push services (`pushServiceHosts` in `apps/runner/src/mesh/web-push.ts`)
  takes `push.pikibun.com`, as it takes the four browsers' services; and a host's operator may add others
  (`PIKIBUN_PUSH_GATEWAYS`), for a team that builds and signs its own app and runs its gateway. The allowlist stays,
  since it is what keeps a person's devices from making their host send to any address at all. The person-log setting
  the first draft proposed for this isn't needed: nobody but a person's own devices subscribes with their hosts.
- **What the project's gateway learns**: which phone is told, when, and how much; never what.

### Incoming webhooks

An outside service (a forge, CI, a monitor, Zapier) tells a session something happened
([what they are for](mesh-brought-back.md#incoming-webhooks)). The edge is the
["relay that forwards HTTP"](mesh-notifications.md#incoming-webhooks-proposed) of the options listed there:

- **The host makes the hook.** A session's owner makes it on the session's host, which keeps it: what it starts or
  messages, as whom (its maker, with a Read-only message unless they chose more), and a secret. The host gives back
  `https://<edge>/hooks/<host device>/<hook id>`.
- **The edge forwards; the host decides.** On a POST the edge checks only the size (1 MiB at most) and its rate limits
  (per hook and per source address), and forwards the body and headers to the host as a new request, `hook`, which
  any device may send. The host checks the HMAC-SHA-256 signature (GitHub's `X-Hub-Signature-256`, or the hook's own
  header) before anything else. The edge answers 202 once the host took it, 503 while the host is off, and keeps
  nothing.
- **What it reads**: each request's body, which it carries in the clear, as any HTTP receiver does. That is why the
  project's edge is optional, and a team may run its own.

### OAuth redirects

[Phase 9](mesh-brought-back.md#phase-9-oauth-that-comes-back-to-the-host-for-document-providers) brings a sign-in
back to `http://127.0.0.1:38421/callback` on the host. That fails for a provider that takes no loopback address
(Tencent Docs), and leaves a person to paste the address by hand when their browser isn't on the host. The edge gives
those providers `https://<edge>/oauth/callback`:

- the host puts its own address and a nonce in `state`, and always uses PKCE;
- the edge forwards the query string to that host, as a new request `oauth-callback` that any device may send, and
  the host takes it only for a nonce it is waiting on;
- the edge sees the authorization code, which is no use without the verifier, kept on the host. A provider that takes
  no PKCE is left out, so the edge never holds anything that signs in.

### Share pages for any browser

[Read-only share links](mesh-brought-back.md#phase-8-read-only-share-links) need a browser that runs the WebAssembly
peer. **Optional**: the edge renders the same view as HTML, asking the host `share` with the link's secret as any
device may, for readers whose browser can't. It then reads what it shows, as whoever serves the page already can
([decision 10](mesh.md#decisions)). A link's owner chooses whether it may be rendered so.

## Role 2: the gateway

The gateway is what makes the hub a peer for someone: it holds a device key for a person who asked, runs the app's
own mesh client for them, and serves the app's API over HTTPS. Browsers then need no WebAssembly and no relay, and
scripts, CI and other agents need nothing but a token.

### Whose key: a delegate, enrolled as a browser

- **One key per person**, made on the hub and enrolled into that person's log by a code from one of their devices
  that says it enrols a hub, pasted on the hub's page after the person signed in there. That also links the hub's
  account to the person, which the console still lacks ([not built, 3](mesh-console.md#not-built)): one account, one
  person.
- **Enrolled as `browser`**, the mesh's limited kind, and not as a new one ([decision 2](#decisions)). A person's log has no
  successor and a log's rules don't change ([decision 12](mesh.md#decisions)), so a new device kind would be refused
  by every host that doesn't know it, and no existing person could ever use it. A `browser` enrolment already gives
  what a delegate needs ([what limits it](mesh-browser.md#what-else-limits-a-browsers-key-proposed),
  [in the log](mesh-log.md#a-browsers-key-proposed)):
  - it enrols no device, shows no code, founds no person and names no successor;
  - in a workspace's log it counts as an admin at most, so a hub can never appoint, change or remove an owner or an
    admin, nor hand a workspace over;
  - it has an end (`until`), after which the person's hosts remove it;
  - it proves itself on each connection by signing a host's nonce, for fifteen minutes at most, so its endpoint key
    can be any key, which matters for [scale](#how-many-people-one-hub-serves);
  - any full device of the person removes it at any time.
- **Thirty days, renewed only by the person.** A code that enrols a hub writes an end thirty days on, where a
  browser's is seven (`BROWSER_DAYS` in `packages/shared/src/mesh-logs.ts`): seven would end a CI job's token whenever
  its person skipped the app for a week. The person's app renews it when it is opened, by signing the enrolment again
  with a later end. Hosts never renew it themselves, or a stolen hub would stay enrolled for good; and the hub can't
  renew itself, which the rules already refuse ([checked](#what-was-checked)). A delegate whose person opens no app
  for thirty days ends, and is enrolled again by a code.
- **It says that it is a hub.** The person's full device that enrols it also signs a setting, `hubs.<device>`, with
  the hub's origin. The app lists it under Devices as "the hub at …", hosts note when a request came through one, and
  a workspace's owners can refuse hubs ([below](#what-a-workspace-decides)). A key that isn't declared still works as
  any browser does: the setting is for honest hubs and their people, not a barrier against dishonest ones.

### What it keeps for each person

| Kept | Why | How |
|---|---|---|
| The delegate key | To sign proofs | Sealed with a key-encryption key from the environment or a KMS, never written plain |
| Their logs and their workspaces' logs | What `MeshClient` keeps on any app | As the console keeps its own, under `MESH_DIR/people/<person>` |
| The door's caches (`seen-hosts.json`, held answers) | Fast answers and the session list while hosts are slow | As an app keeps them; cleared with the person ([#726](https://github.com/OpenCara/pikibun/issues/726)) |
| API tokens and an audit of what it did as them | The API, and the person's view of it | Rows in the account service's database |

**No session's content is kept** ([decision 6](#decisions)). A view passes through on its way to the client and isn't stored, so
removing a member from a workspace leaves no copy behind on a hub. History while a host is off is better answered
inside the mesh, by a person's other hosts keeping a copy ([open questions](mesh.md#open-questions)).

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
- **What it did, for its person to see**: `GET /api/hub/activity` lists every request the hub made as them, with the
  client and token it came from, the workspace and session, and the outcome. It is what makes trusting a gateway
  checkable.

Two audiences, two promises ([decision 5](#decisions)):

- **The app's routes are internal.** They move with the app. A client sends its version (`X-Pikibun-App`), and the
  hub refuses a major version it doesn't serve rather than misread it.
- **A public API, `/api/v1/`, is designed around resources, and stable**: workspaces, sessions (start one with
  repositories and a model, or `auto`; archive), messages, views (read and follow), notifications and webhooks. It is
  described by an OpenAPI document generated from the [request schemas](request-schemas.md), and each route calls
  the door underneath.
- **The same API as an MCP server**, `/mcp`, so other agents and tools can start and drive Pikibun sessions with a
  token and nothing else.

### Signing in and tokens

- **Browsers**: the account service's cookie sign-in, as now.
- **Apps and the terminal**: the OAuth 2.0 device authorization grant (RFC 8628), on the account service's existing
  native codes (`/api/auth/native/*`, app codes). An access token lasts an hour; a refresh token lasts thirty days,
  rotates on each use and is bound to the client it was given to. Each is listed, named and revoked under
  **Settings › Hub › Signed-in apps**.
- **Scripts, CI and agents**: personal access tokens, shown once and kept hashed, with an end and scopes.
- **Scopes narrow; roles decide.** `read` (lists, views, side asks), `write` (sessions and messages) and `manage`
  (workspace settings, members and roles). **`manage` is off on every hub unless its person turns it on**
  ([decision 2](#decisions)): those changes are rare, and are made from a person's own devices, where a stolen hub can't make them. The hub
  refuses what a token's scope doesn't cover before it asks any host; hosts then decide by the person's role, as for
  any device. A token never does more than its person.

### How many people one hub serves

Measured ([below](#what-was-checked)), an endpoint costs a hub little: about 0.7 MiB and three file descriptors,
with no thread of its own. What limits it is the hosts: a proof holds one connection, and a host takes 64 connections
at once and 4 from one peer, dropping the one idle the longest to make room ([requests](mesh.md#what-is-built)). So:

- **At first, one endpoint per active person**, opened lazily and closed after ten minutes idle, each proving its
  person's delegate key. That is the browser's own pattern, and needs nothing new from hosts. It fits a team of tens
  on one hub, a busy team host being the first to feel it.
- **Later, many people on one connection**, where that is measured to be needed: a request carries a proof of its own
  (`as`: a delegate key and its signature over the connection's nonce), so one hub endpoint serves everyone it acts
  for. That changes `pikibun/mesh/1`, which every host has to learn.

### What a workspace decides

Its owners and admins can set `hubs.allowed` in the workspace's log: unset (any hub, the default), a list of
origins, or `none`. Hosts refuse requests from a delegate key whose person declared it for a hub that isn't listed.
It binds only hubs that are declared ([above](#whose-key-a-delegate-enrolled-as-a-browser)), which is what a
workspace can know.

## Role 3: the host

The hub's machine is usually the one computer of a team that is always on, has a public address, and has room. It can
run `pikibun connect` as well, in a process or container of its own (the sandbox needs privileges the HTTP server
must not have). It is then an ordinary host, which nothing about the hub changes:

- **Sessions that outlive laptops.** Members start sessions on it where its person offered it and an owner or admin
  accepted ([sharing a host](../hosts.md#sharing-a-host)), on the models Pi is signed in to there.
- **The workspace's home**: its database, its memory, its schedules' clock and its backups
  ([phases 3 and 4](mesh-brought-back.md#phase-3-a-workspaces-database-with-its-memory-in-it)), which want a host
  that is on.
- **Whose host it is.** Its operator's, by default. For a team, a person founded for the service (for example,
  "Acme's server"), whose recovery code the workspace's owners keep and whose other devices are theirs. The host's
  sessions still run as their owners; what the host's person decides is which workspaces it is offered to, and its
  models.

## How each client reaches Pikibun

| Client | Today | With a hub |
|---|---|---|
| Browser, recent | A peer through WebAssembly and a relay, with a key that expires in seven days | Either that, or through a team's gateway with a cookie: no WebAssembly, no relay, nothing lost when Safari drops the site's storage |
| Browser, older or locked down | Can't | Through a team's gateway |
| Phone app | A peer while open; told nothing while closed | A peer while open, its data going directly to hosts; **pushes through the push gateway** while closed |
| Desktop app, terminal | A peer | A peer; a team's gateway where UDP is blocked |
| Script, CI, another agent | Can't | The public API or `/mcp` with a personal access token |
| GitHub, Sentry, any webhook | Can't | The edge's `/hooks/` |

Native apps stay peers first, and use a hub only for what only it can do (pushes, a network that allows only HTTPS),
so a hub's operator sees as little as each person's choice allows. On a hub's own origin, the web page asks on first
visit whether this browser is to be a peer or go through the hub.

## Deployment

One `docker compose` file, each service optional:

- `hub`: `apps/server`, with `HUB_EDGE`, `HUB_PUSH`, `HUB_GATEWAY` and `MESH_CONSOLE`, its database (SQLite or
  Postgres) and `MESH_DIR` on a volume, and `HUB_KEY` (or a KMS key) that seals the delegate keys.
- `host`: `pikibun connect` with Pi signed in, its state on a volume of its own.
- `relay`: iroh's relay with address discovery.
- A reverse proxy for TLS, which forwards WebSocket upgrades and keeps them open.

## What it costs, and what it doesn't protect against

- **A gateway's operator can act as each person who enrolled it**, within a browser's limits and the hub's scopes,
  until that person removes it: they read every session those people read and send what they may send. That is the
  old server's trust, taken back one person at a time, which is why it is opt-in, limited, ended by time, listed on
  every device, run only by teams for themselves, and accountable in its activity list.
- **Whoever holds the hub's sealing key holds every delegate key.** A stolen hub is ended by its people removing
  their delegates from any full device; each host stops honouring one when it syncs
  ([decision 4](mesh.md#decisions)), not before.
- **The edge reads what it carries in the clear**: webhook bodies, OAuth codes (useless without PKCE's verifier) and
  rendered share pages. It reads no push and no relayed traffic.
- **The push gateway learns which phone is told, when and how much**, for every person whose phone uses it.
- **A hub is a single place many people depend on**, though not a single point of failure: when it is down, peers
  still work and only its conveniences stop.

## Phases

Each phase is useful alone, needs none of the later ones, and is a pull request of its own ([decision 7](#decisions)). Simplest to
trust first: the first two hold no person's key.

1. **The push gateway.** `/push/subscriptions` and `/push/<id>` in `apps/server` behind `HUB_PUSH`, checking VAPID and
   forwarding to APNs and FCM; `push.pikibun.com` in the hosts' allowlist and `PIKIBUN_PUSH_GATEWAYS` (built). Then the
   apps' half, started at once: subscribing through the gateway, the iOS Notification Service Extension, and
   Android's push module.
2. **The edge's forwarding.** `hook` and `oauth-callback` on hosts, `/hooks/` and `/oauth/callback` on the edge, and
   the optional rendered share page.
3. **The gateway, for browsers and scripts.** A code that enrols a hub for thirty days, and the app's renewal; one door
   per person, one endpoint each; the app's routes over HTTP and the WebSocket stream; cookie sign-in; `httpDoor` in
   the web build, with the first-visit choice; the activity list; `manage` off by default.
4. **Tokens and the public API.** The device authorization grant, refresh and personal access tokens, scopes, the
   **Signed-in apps** page; `httpDoor` in the native and terminal builds; `/api/v1/`, its OpenAPI, and `/mcp`.
5. **The host beside it and the compose file**, with the service person for teams; `hubs.allowed`.
6. **Later, where measured to be needed**: many people on one connection.

## Decisions

This note's own, numbered apart from [the mesh's](mesh.md#decisions); a reference that links here is one of these.

The owner confirmed each of these on this note's pull request (#733).

1. **A gateway is built**, after the parts that hold no person's key: the push gateway first, then the edge's
   forwarding, then the gateway, then its tokens and public API.
2. **The delegate is a `browser` enrolment**, for thirty days, renewed only by its person's app, never by hosts or by
   itself. The hub refuses `manage` unless its person turned it on.
3. **The project runs the push gateway and the relay**, and may run the edge's forwarding; **it runs no gateway**.
   Teams that want one run their own.
4. **Pushes go through a Web Push gateway** that sees ciphertext only, and that hosts reach by their allowlist.
5. **Two APIs**: the app's routes as an internal API that moves with the app, and a stable, resource-shaped
   `/api/v1/`, also served as an MCP server.
6. **No hub keeps session content.** `hubs.allowed` is unset by default, letting any hub in.
7. **One pull request per phase**, after this note.
8. **The phones' half of the push gateway starts with its first phase**, since the iOS extension waits on review.

## What was checked

On a developer's computer (Linux, Node.js 26), before any phase:

- **A browser's enrolment can be renewed with no change to the rules.** In a person's log, the device that enrolled a
  browser's key, or a full device enrolled after that, signs the key's enrolment again with a later `until`, and the
  person's state then gives the later end. The key signing its own enrolment is refused as `malformed`. Run with the
  log's own judgement (`resolveUser`) on a log made for it; [the tests](../../tests/user-log.test.ts) already show an
  older device changing what a newer one is.
- **What an iroh endpoint costs on a server**: one process opened 400 endpoints (no relay, each on its own UDP port),
  each of which connected to one host endpoint and pinged it. Each cost about 0.55 to 0.7 MiB of memory and three file
  descriptors, and no thread; opening one took about 80 ms. Past 64, a few pings failed as the host dropped its
  longest-idle connections, as it is meant to. Endpoints with a relay, which hold a connection to it each, weren't
  measured.
- **More than one person's door in one process**: nothing in `packages/client` or the mesh's code in
  `packages/shared` keeps state per module but constants and caches that any person may share (a date formatter's
  cache, a WeakMap of encodings); each `MeshClient` is given its own storage. The console already runs a `MeshClient`
  in the account service's process.

## Built

**Phase 1, the server's half.** The push gateway, in `apps/server/src/push` behind `HUB_PUSH`
([the account service](../self-hosting.md#the-push-gateway)): `POST /push/subscriptions` keeps a phone's APNs or FCM
token with the VAPID key of the host that will push, in `push_subscriptions`, and gives back an address of 32
random bytes; `POST /push/<id>` takes a push only with that key's VAPID signature (ES256, this origin as its audience,
an expiry within 24 hours), `aes128gcm`, a TTL and at most 2,900 bytes, and forwards the ciphertext as it came, to APNs
over HTTP/2 with a provider token made every 40 minutes, or to FCM's HTTP v1 API with a service account's token;
`DELETE /push/<id>` removes one. A device the provider says is gone (APNs' 410 or token errors, FCM's `UNREGISTERED`, and no other 404) is deleted and
answered 410, which hosts take as "forget this subscription"; a subscription neither its phone nor a push renewed
(`seen_at`) in 30 days is deleted, and a push to a subscription the gateway doesn't have is answered 404
`no_subscription`, which hosts take the same way. With `HUB_PUSH` off, every `/push/` route answers 503
`push_gateway_off`. Hosts forget a gateway's subscription on its 410 and its `no_subscription` alone, and keep it
through any other answer, a bare 404 included; a browser's push service's 404 or 410 still forgets the browser
([above](#the-push-gateway-for-the-phone-apps)). Limits: 20 subscriptions for one device token, 10 new ones an hour from one client
address (an IPv6 /64 counting as one; the proxy's last `X-Forwarded-For` hop behind `TRUST_PROXY`), 120 new ones a
minute for the gateway, and 60 pushes every ten minutes for one subscription. Two identical subscriptions made at once
are one (`ON CONFLICT DO NOTHING`). Hosts send to `push.pikibun.com` and the gateways named in
`PIKIBUN_PUSH_GATEWAYS`, and only to their `/push/<id>` addresses (`allowedPushEndpoint`).

`tests/push-gateway.test.ts` checks it with the host's own code: a push the host signs and encrypts reaches the
provider byte for byte and opens with the phone's key; every refusal above; a gone device forgotten; the limits; APNs
against a local HTTP/2 server (headers, payload, the provider token verified with its public key and made again, and
Apple's answers); FCM against a stand-in for Google (the service account's assertion verified, the message, and its
answers); and the configuration. It also checks the contract between hosts and gateways with the host's own
`HostNotifications`: a server with `HUB_PUSH` off answers a push, a subscription and a removal 503 and removes
nothing; a host keeps a phone through a gateway that is off and through a 404 at the gateway's address that isn't
`no_subscription` (a proxy's page, an empty answer, an earlier release's `not_found`), forgets one the gateway removed
(`no_subscription`) or whose device is gone (410), and still forgets a browser its push service answers 404 for.

**Not built, and not checked**: the apps' half (subscribing through the gateway, and again each time the app opens,
the iOS Notification Service Extension that decrypts a push, Android's push module), without which nothing uses the
gateway; and a push sent to
Apple's or Google's real services, which needs the project's credentials. `push.pikibun.com` isn't deployed.
