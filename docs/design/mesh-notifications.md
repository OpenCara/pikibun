# Notifications, incoming webhooks and share links

Status: notifications are built on the cut-over branch of [the mesh](mesh.md), as part 7f of
[step 7](mesh.md#step-7-in-parts). A session's host keeps a feed and sends Web Push (`apps/runner/src/mesh/notifications.ts`,
with the encryption and the signature in `web-push.ts`); the words, the preferences and what tells of what are
`packages/shared/src/notifications.ts`; the request `notifications` and the actions `notify-*` are in
`packages/shared/src/mesh.ts`; the app's seven names are answered in `packages/client/src/mesh-api.ts`. **Nothing
pushes to the iPhone, iPad or Android app** while it is closed ([the phone apps](#the-phone-apps)). Incoming webhooks
and share links are **proposed** and not built: each needs an address anyone can reach, and which kind is the
owner's decision ([Decisions for the owner](#decisions-for-the-owner)).

## Why

The Pikibun server told a person when a session needed them: it saw every session's activity, kept a feed per person
that open apps asked every 20 seconds, sent Web Push to browsers with a VAPID key of its own, and pushed to the iPhone
app through Expo's push service. It went with the server. In the mesh the one that knows a session needs someone is
the host that runs it, so that host tells them.

## What tells of what

- **Three events**, as before: a session waits for its people (an approval, or a password sudo asks for), finished
  the message it worked on, or stopped on an error. A run that was stopped, and a host that starts and finds a
  session already done, tell nobody (`activityNotification`).
- **Two people**: the session's owner, and whoever sent it the latest message in the last 24 hours, by the app or as
  a message between sessions. Each is told only if the workspace's log lets them read the session then.
- **Where the activity comes from**: the session reports it to its host as it reported it to the server
  (`ActivityReporter` in `apps/runner/src/activity.ts`), through `activityChanged` in the runner's config, which the
  mesh's runtime gives the host's `MeshSessions`.

- **A mention is a fourth event**, of a room and not a session: the host that keeps a workspace's room tells each member
  a message mentions, but not its author ([mentioning a person](rooms-and-agents.md#mentioning-a-person)).

## The feed

The session's host keeps, for each person it told, what it told them: the event, the session, its title and its
workspace's name, for 24 hours and at most 100 a person. A device of that person reads it with the request
`notifications` and the action `feed`, after a cursor the host gave it; the host answers a person's own devices
only, as its copy of their log lists them, and a browser's only on a connection that proved its key. The action
`handled` marks what a device showed, as the server's did; the app uses it to show a notification on one device
only where it pushes to the phone too, which it now never does.

The app reads the feeds of every host it knows: its person's own and those of its workspaces' members, at most 64,
all at once, every 20 seconds while a page is in front or an app is open (`GET /api/notifications/feed`, whose
cursor is each host's cursor in one). A page with Web Push reads it too, since a push may not come: the page's
notification and the pushed one carry the same tag, `session:<id>`, so the second replaces the first rather than
showing twice. It applies its person's preferences itself and words the notification on the device, so the
session's host needs nothing of them.

The feed is kept in memory: a host that restarts forgets it, and an open app then misses what happened while it was
off. A notification is a nudge, and the session it names says the rest.

## Web Push

A browser is told while no Pikibun page is open by Web Push: its push service (Google's, Mozilla's, Apple's or
Microsoft's) accepts a message for one subscription from anyone who signs the request with the key the subscription
was made with (VAPID, [RFC 8292](https://www.rfc-editor.org/rfc/rfc8292)) and encrypts it for that browser
([RFC 8291](https://www.rfc-editor.org/rfc/rfc8291)). No central sender is needed, so a host sends it itself.

- **Each host has a VAPID key of its own**, a P-256 pair made on first use and kept in `notifications.json` in its
  mesh directory, `0600`, with its person's preferences and the browsers it pushes to.
- **A browser subscribes with one of its person's hosts**: the first they trust with their tokens, or else the first
  of their hosts (`GET /api/notifications/config` gives that host's public key, and `POST
  /api/notifications/devices` keeps the subscription there, with `notify-subscribe`). It is bound to the device that
  subscribed, and a host pushes to it only while its person's log lists that device: a removed browser gets nothing
  more. A browser subscribes again each time it opens, and keeps the ID it had, so the one it saved stays good: the
  app turns notifications off on a browser whose saved ID its host no longer lists, taking that as the subscription
  removed from another device. The app does this when it opens, in the same step that starts reading the feeds
  (`createNotificationDelivery`, which `Shell` in `apps/nsh/src/Root.tsx` calls); the cut-over ([#593](https://github.com/OpenCara/pikibun/pull/593))
  dropped that call, so until [#778](https://github.com/OpenCara/pikibun/issues/778) no app read a feed or subscribed
  again on opening. A host keeps at most 20, and forgets one its
  push service says is gone (404 or 410). For an address on a push gateway for the phone apps, only the gateway's
  410 and its 404 `no_subscription` say that: any other answer there is a push that failed, and the subscription is
  kept ([the push gateway](mesh-hub.md#the-push-gateway-for-the-phone-apps)).
- **Only to the four push services**, over HTTPS on port 443, as the server sent; never to another address a
  browser gives (`allowedPushEndpoint`).
- **Your own hosts push to your browsers, never another person's.** A session often runs on another member's host.
  That host tells your own hosts (`notifications` with the action `push`: the workspace, the session, the event and
  the session's title), and each of them pushes to the browsers that subscribed with it, worded with your
  preferences. So no other person's host ever holds a subscription of yours, and the one that pushes is one you
  trust. A host takes `push` only from a host of a person who is a member of a workspace with its own, and at most
  30 from one host in ten minutes.
- **The payload** is the notification and the page it opens (`/#/s/<session>.<host>`), as `sw.js` shows it. A
  push's contact (the `sub` of its signature) is `PIKIBUN_WEB_PUSH_CONTACT` where a host sets it to a `mailto:` or
  `https:` address, and the project's repository otherwise.
- **While its host is off, a browser gets nothing pushed**, though the session's host told the feed: an open page
  still shows it.

## Preferences

Which events a person is told of, and whether a notification names the session and its workspace, are their own
(decision 1: a person's private preferences go between their own devices and into no log). Each of their hosts
keeps them with the time they were chosen. `PUT /api/notifications/preferences` writes them to every host of theirs
that is reached; `GET /api/notifications/config` reads the newest from those it reaches, and gives it to any of them
that has an older choice. A host that was off has the older choice until an app next reads the config. The private
preferences of [7c](mesh-preferences.md#a-persons-private-preferences), which go between a person's devices and into
their backup, are built; these could move there (proposed).

**The switch for mentions goes beside the others** (`mentions` next to `preferences`), in what a host answers and in what
it is given. The others are parsed strictly: an app or a host from before mentions would refuse all of them for one it
doesn't know, and an app would then show the defaults and save those. An older app that changes its own switches leaves
this one as it was, and an older host, whose config names no such switch, is given the others without it.

## The phone apps

Plainly: **nothing pushes to the Pikibun app on an iPhone, an iPad or Android while it is closed**, and nothing in the
mesh can without a sender the project runs.

- **iPhone and iPad.** Apple's push service (APNs) takes a push for an app only signed with that app's own key, an
  APNs key or certificate of the Apple developer account that publishes `com.pikibun.app`. No host has it, and none
  should: whoever holds it can push to every copy of the app. The Pikibun server reached the app through Expo's push
  service, which holds that key for the project's Expo project and relays to Apple. As the server's own notes put
  it, Expo takes a send without an access token unless the project turns on its enhanced push security; whether it
  is on now wasn't checked here. So hosts could send through Expo as the server did, but that is still a sender the
  project runs: its Expo project, its key at Apple, its quota, a switch that stops every host at once, and Expo and
  Apple read what passes. Using it, or running a sender, is the owner's decision, and isn't built: every host
  answers that it pushes to no phone (`pushesToPhones: false`), so the app no longer asks Expo for a token, and
  `POST /api/notifications/devices` refuses one.
- **Android.** The app has no push module there at all (`pushModule` is the iPhone's alone), and Firebase Cloud
  Messaging for an app likewise needs the project's own credentials.
- **What works with no sender**: the apps show notifications while they run, from the feed, as the desktop apps do;
  a phone pauses an app soon after it leaves the screen. A browser on the phone gets Web Push from a host: Chrome on
  Android, and Safari on an iPhone or iPad for a site added to the Home Screen. That is how a phone is told while
  Pikibun is closed, with nothing the project runs (not tried on a phone).
- **The options, for the owner**: leave it at that (built); let hosts send through the project's Expo project, with
  enhanced push security off, since a token for it can't be handed to every host; or run a push sender of the
  project's own, which hosts ask and which holds the key, learns who is told when, and reads what it relays unless
  the app decrypts notifications itself with a key of its own (a notification service extension on iOS, which the
  app doesn't have).

## Incoming webhooks (proposed)

An outside service (a forge, a CI, a monitor) tells Pikibun of an event by an HTTP request to an address it was
given, to start a session or message one. The server took them; the mesh has no address anyone can reach. What any
of the options below needs alike: an address per hook that names the host and the hook; a secret per hook that signs
each request (HMAC-SHA-256 of the body, as GitHub's `X-Hub-Signature-256`), checked by the host before anything else;
a hook made by a session's owner, acting as them with a Read-only message unless they chose more; and a host that is
on. Polling needs none of it, and is how a host already follows the pull request a session opened.

| Option | What it costs | What it exposes |
|---|---|---|
| The host reached through a tunnel (Cloudflare Tunnel, Tailscale Funnel), as [a session's tunnel](tunnel.md) is | A tunnel provider's account and its program on the host; a fixed address needs a named tunnel and a domain | The provider ends TLS and sees each request; the host answers the internet on one path |
| A relay that forwards HTTP to a host by its device key over iroh, run by the project or a team | Someone runs and pays for it, and it has to be up; abuse is theirs to bound | It sees each request and who is told; it decides nothing, since the host checks the signature |
| A host with a public address, a domain and a certificate listens itself, as [7d](mesh.md#step-7-in-parts)'s relay host does | That host's setup | That host answers the internet |
| No webhooks: a host polls the service with its person's credential | Latency, and the service's rate limits | Nothing new |

## Share links (proposed)

A share link let someone who is no member read one session: its view and its artifacts, read as its owner, without
side asks (`${S}/link`, `/api/shared/*`). `${S}/audience-sharing` was the owner's consent for content to pass
between sessions that different people read, where a share link counted as everyone. The mesh asks no such consent,
though an owner's message passes content between their workspaces
([Messages between sessions](mesh-between-sessions.md#what-the-host-records)), and the app no longer shows the switch;
the route waits with share links. In the mesh a reader with no
device key is nobody a log names, so the session's host has to decide from something else: a secret the link carries,
which its owner makes and the host keeps beside the session's roles, and which its owner revokes there. A link works
only while the host is up.

| Option | What it costs | What it exposes |
|---|---|---|
| A page served by the project, as [a browser](mesh-browser.md) is: the link (`…/#share=…`) carries the host's address, the session and the secret; the page opens an endpoint with a throwaway key, through a relay, and asks the host | Nothing new to run beyond the page and decision 9's relays, which a browser needs anyway; a reader needs a browser that runs WebAssembly | Whoever serves the page can read what it shows (decision 10); the relay sees who reads; whoever has the link reads |
| The host reached through a tunnel, serving plain pages | As for webhooks; and a page the host renders itself | As for webhooks, for every reader |
| A relay that forwards HTTP | As for webhooks | As for webhooks |
| A copy published elsewhere (a gist, a static page) | Nothing to run | It isn't live, and the copy can't be taken back once read |

## Decisions for the owner

1. **Phones**: whether hosts may send through the project's Expo project (which means keeping its enhanced push
   security off), or the project runs a push sender, or phones are told through a browser added to the Home Screen
   and the app only while it is open (built).
2. **Webhooks**: whether they come back, and through which of the four options; who may make one, and what its
   requests may do in a session.
3. **Share links**: whether they come back, and through which option; the first proposed here needs no new server.
4. **Where the preferences live**: on each host as now, or among 7c's private preferences, which are built.

## What it doesn't protect against

- **Push services learn** that a push passed, when, its size and which browser it was for; they can't read it.
- **A member of a workspace with you can make your browsers show a notification** of their wording, about a session
  on their host: up to 30 from each of their hosts in ten minutes. Your host can't check that the session exists or
  needs you, since sessions are in no log and only the asking host would answer. It opens that host's session, which
  the app reads from that host as it would any.
- **A host of yours holds its VAPID key and your browsers' subscriptions**, so whoever controls it can push to them.
- **A session's host learns which of your hosts it tells**; it reads your log anyway.
- **Nothing is retried.** A browser whose host is off, and a feed that restarted, miss what happened then.

## What was checked

`tests/mesh-notifications.test.ts`, between hosts and apps on one computer over loopback with no relay, with a stand-in
for the push services that keeps what was sent:

- Which activity tells of what, the words with and without the session's title, what a preference lets through, and
  the parsing of the request.
- A host's Web Push: a payload sealed for one browser's keys opens with those and not another's, the VAPID signature
  verifies with the key it names and is for the push service's origin, and endpoints other than the four push
  services' are refused.
- Ana's laptop runs a session in a workspace with Bo; her browser subscribes with the laptop, another with her second
  host. When her run finishes, the laptop pushes to hers, signed with its key and readable by her browser alone, and
  tells her second host, which pushes to the other with a key of its own; Bo is told nothing. Her app's feed has it
  once; `handled` takes it once. When Bo's message finishes, his own host pushes to his browser and his app's feed
  has it, and Ana is told as the owner. With finished turned off, nothing is pushed or shown. A test reaches both her
  browsers, and one whose push service says it is gone is forgotten. A subscription is removed; a phone's token, and
  a push service that isn't one of the four, are refused; a browser that subscribes again keeps its ID. Another person's device reads no feed of hers, an app's
  `push` is refused, as is one about a workspace the two don't share, and a host's 31st in ten minutes. The newest
  preferences win, and a host that missed them is given them.
- `tests/mesh-app-map.test.ts` and `tests/mesh-app.test.ts`: the seven names are the host's, and none waits.
- `apps/nsh/tests/push.test.tsx`: a browser with notifications on subscribes again with its host each time the app
  opens, with the same subscription, and keeps its ID; one whose saved ID its host no longer lists turns them off.
- `tests/push-gateway.test.ts`: which answers make a host forget a subscription, for a push gateway's address and for
  a browser's push service ([the push gateway](mesh-hub.md#built)).

## Not checked

- **The real push services**, and a browser's service worker receiving a push: the stand-in checks what was sent,
  and decrypts it as a browser does.
- **A phone**: Safari on a Home Screen site, Chrome on Android, and the apps showing notifications while open on the
  mesh (the app's tests run against fixtures).
- **Expo's current rules**: the sandbox this was built in reaches no network.
- **Two computers**, and a host restarted between an event and its reading.
- **That a browser replaces** a page's notification with a pushed one of the same tag, rather than showing both.
