# The account service

Pikibun needs no server ([how it works](how-it-works.md)). This page is about what is left of the one it had, in `apps/server` and the Docker image: it serves the web app's files, and signs people in with GitHub or a username and password. It keeps accounts and nothing else: no workspace, session, host or credential. Optionally it is also [a console of your mesh](#the-mesh-console), as a device of your identity, and [a push gateway](#the-push-gateway) for the phone apps, which keeps their subscriptions and reads none of what it forwards.

Nobody needs to run it. The sign-in is kept for an account that holds a person's encrypted backup ([decision 13](design/mesh.md#decisions)): one file per account, sealed on the device with a passphrase this service never sees, at most 16 MiB (`GET`, `PUT` and `DELETE /api/me/backup`; [how](design/mesh-account-backup.md)). A host signs in to it with `pikibun mesh account sign-in`, and the app keeps a backup there through such a host; the app doesn't sign in itself. The web app is plain files that anything can serve; this serves them with the headers they need.

Coming from a Pikibun server with workspaces in its database? Export them with the last release that has them, before you update: [Moving from a Pikibun server](local.md). This release refuses `--mesh-export`, `--dump` and `--import-dump`, and reads none of the old tables, which it leaves in the database as they were.

## Docker

```sh
cp apps/server/.env.example .env      # set APP_ORIGIN, the public https:// origin
docker compose up -d
docker compose exec pikibun node dist/server/main.js --create-admin admin   # with ADMIN_USER_IDS=password:admin in .env
```

The image listens on port 8787 with plain HTTP: terminate TLS in a reverse proxy, and set `TRUST_PROXY=true` only where that proxy sets `X-Forwarded-Proto` and `X-Forwarded-Host`. It keeps SQLite in the `pikibun-data` volume; `docker compose --profile postgres up` with a `postgres://` `DATABASE_URL` uses Postgres. The image sets `PASSWORD_AUTH=true` and `SIGNUP=off`: it takes no new account until you say so.

## The web app

`pnpm build` writes the web app to `dist/client`, which the image holds and `STATIC_DIR` names. It is a peer of the network through iroh compiled to WebAssembly, so building it needs Rust ([how](design/mesh-browser.md#building-it)). A file `mesh.json` beside it, `{ "relays": ["https://…"] }`, names the relays the page uses, and the server's Content-Security-Policy allows them, beside `relay.pikibun.com`, which the page uses without it; name there the relays your workspaces name too, as a browser uses no relay its page doesn't allow. A page served elsewhere must let it connect to whichever its `mesh.json` names ([the web build](design/mesh-app-screens.md#the-web-build)). A browser that keeps a signed release's build serves its page with the policy signed into it (`web-policy.json`), whatever your server sends, and adds to its `connect-src` only the relays `mesh.json` names ([signed web builds](design/mesh-web-signed.md#the-service-worker)).

The project's released images carry a web build signed with Pikibun's release key, which a browser's service worker then keeps to, at any origin that serves it; an image or a build of your own is unsigned and runs as before ([signed web builds](design/mesh-web-signed.md)). `node scripts/verify-web.mjs https://your.origin` checks what your origin serves against the build's manifest, and says whether it is signed. A browser that kept a signed build of your origin refuses an unsigned one there later, until its site data is cleared.

## Configuration

Read once at start-up from the environment ([`apps/server/.env.example`](../apps/server/.env.example) describes each):

| Setting | What it is |
|---|---|
| `APP_ORIGIN` | The public origin, such as `https://pikibun.example.com`. Required |
| `HOST`, `PORT`, `TRUST_PROXY` | Where it listens (`0.0.0.0:8787`), and whether a proxy's forwarded headers are believed |
| `STATIC_DIR`, `PREVIEW_ORIGIN`, `PREVIEW_STATIC_DIR` | The web app's build, and a second origin serving another build |
| `WEB_APP` | `off` serves the [console](design/mesh-console.md) alone: every page but `/console` leads to it. `on` by default |
| `MESH_CONSOLE`, `MESH_DIR`, `MESH_RELAYS`, `MESH_CONSOLE_NAME` | The [console](design/mesh-console.md) of the mesh, `off` by default |
| `RELAY_ACCESS_TOKEN`, `RELAY_URL` | With the console: the token a relay asks whom to carry with, and the relay's address ([a private relay](design/mesh-relays.md#a-private-relay-that-asks-the-console)) |
| `HUB_PUSH`, `APNS_KEY_FILE`, `APNS_KEY_ID`, `APNS_TEAM_ID`, `APNS_TOPIC`, `FCM_SERVICE_ACCOUNT_FILE` | The [push gateway](#the-push-gateway) for the phone apps, `off` by default, and the APNs and FCM credentials it forwards with |
| `DATABASE_URL` | `sqlite:///data/pikibun.sqlite` (the default) or `postgres://…`. It holds accounts and their sign-ins |
| `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET` | A GitHub OAuth app whose callback is `<APP_ORIGIN>/api/auth/github/callback`. Sign-in asks GitHub who the person is and for a verified email address (`read:user user:email`), and keeps no token |
| `PASSWORD_AUTH` | `true` offers a username and password |
| `SIGNUP` | `open` (anyone who reaches it) or `off` (only `ADMIN_USER_IDS`'s GitHub accounts and `--create-admin`). Unset: GitHub open and passwords off, except in the image, which sets `off` |
| `ADMIN_USER_IDS` | The administrators, such as `github:12345,password:alice`: they list accounts and suspend one |
| `TEST_AUTH_ENABLED`, `TEST_AUTH_SECRET`, `TEST_AUTH_EXPIRES_AT` | Loopback development only |
| `MESH_CONSOLE`, `MESH_DIR`, `MESH_RELAYS`, `MESH_CONSOLE_NAME` | The [mesh console](#the-mesh-console): `on` to run it, where it keeps its device key and logs (`/data/mesh`), its relays, and its name |

`LOCAL_MODE`, `SESSION_SECRET`, `VAULT_KEY`, `GIT_DIRECT`, the storage and workspace database settings and `SIGNUP=invite` went with what they configured; an environment that still sets them is not refused, and `SIGNUP=invite` is: set `SIGNUP=off` (or `open`) in its place. The deploy workflow (`scripts/deploy-server.sh`) does that itself, turning `SIGNUP=invite` into `SIGNUP=off`.

## The mesh console

With `MESH_CONSOLE=on`, the server is also a management console of your mesh, as Tailscale's admin console is of a tailnet: an administrator opens `<APP_ORIGIN>/console`, pastes a code one of their devices shows (`pikibun mesh enrol`), and the server joins their identity as a device. From then on it lists every machine of theirs and of their workspaces' members, which hosts answer and how (directly or through a relay, on the LAN, Tailscale, ZeroTier or the internet), when each was last seen, and each workspace's members and hosts. It is a peer and not an authority: hosts never ask it anything, and they work the same while it is down. What it costs, and what it doesn't do yet: [its design note](design/mesh-console.md).

The image ships iroh's Node.js binding for it. Keep `MESH_DIR` on the data volume: it holds a device key of the administrator's identity, which their other devices remove if the server is lost.

## The push gateway

With `HUB_PUSH=on`, the server is also a push gateway for the phone apps, as `push.pikibun.com` is ([its design](design/mesh-hub.md#the-push-gateway-for-the-phone-apps)). A phone asks it for a subscription with its APNs or FCM token and the VAPID key of the host that will push to it (`POST /push/subscriptions`), and gets back an address, `<APP_ORIGIN>/push/<id>`, that it keeps with that host as a browser keeps its push service's. The host then pushes there by Web Push, encrypted for the phone. The gateway takes a push only signed by that host's key for this origin, at most 2,900 bytes and 60 every ten minutes for one subscription, and forwards the ciphertext to Apple or Google as it came: it reads none of it. It learns which phone is told, when, and how much. A device Apple or Google say is gone is forgotten, and the host told so (410), and so is a subscription that neither its phone (subscribing again) nor a push renewed in 30 days (a push to it is answered 404 `no_subscription`). Hosts forget a phone only on those two answers. With `HUB_PUSH` off, the server answers every `/push/` address 503, which hosts take as "not now": turning the gateway off, or losing the variable in a deployment, stops pushes until it is back and loses no phone's subscription.

Only an app's publisher can push to it, so this is for the project's own gateway, or for a team that builds and signs its own app. It needs an https `APP_ORIGIN` and at least one of:

- **APNs**: `APNS_KEY_FILE`, the authentication key (`.p8`) from the Apple developer account that publishes the app, with `APNS_KEY_ID` and `APNS_TEAM_ID`; `APNS_TOPIC` is the app's bundle ID, `com.pikibun.app` unless set. A development build of the app subscribes with `sandbox: true`, and is sent to Apple's sandbox.
- **FCM**: `FCM_SERVICE_ACCOUNT_FILE`, a Firebase service account's JSON key for the app's project.

Hosts send to `push.pikibun.com` and to the gateways their operator names in `PIKIBUN_PUSH_GATEWAYS` ([for hosts](notifications.md#for-hosts)). New subscriptions are limited to 10 an hour from one address (an IPv6 /64 counting as one) and 120 a minute for the whole gateway. Behind a reverse proxy, set `TRUST_PROXY=true` so that the address is the one the proxy adds last to `X-Forwarded-For`; otherwise every phone shares the proxy's.

## Administration

```sh
node dist/server/main.js --create-admin USERNAME     # makes password:USERNAME, listed in ADMIN_USER_IDS, and asks for its password
node dist/server/main.js --reset-password USERNAME   # a new password for an account that forgot its own
node dist/server/main.js --migrate-only              # apply the database's migrations and stop
```

An administrator's sign-in reaches `/api/admin/overview` (how many accounts, how many suspended), `/api/admin/users`, and `/api/admin/users/:id/suspend` and `unsuspend`; and the mesh console's `/api/admin/mesh`, `/api/admin/mesh/enrol` and `/api/admin/mesh/sync`, which `/console` shows. No page of the app shows the account routes: administering workspaces, sessions and hosts went with the server that kept them.

## Not built, not checked

- Any screen of the app that signs in to this service. Hosts do, from the command line.
- The image was built and started by CI's `image` job, which checks that it is healthy, that sign-up is off, and that it answers no workspace. It was not deployed from this branch.
- The old tables are left in a database that had them, and a new database still gets them from the migrations: nothing reads or drops them.
