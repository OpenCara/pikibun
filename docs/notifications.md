# Notifications

The host that runs a session tells you when it needs you or is done, in your browser or the Pikibun app:

- **Waiting for you**: the agent waits for an approval, or sudo asks for your password.
- **Finished**: the agent finished the message it was working on.
- **Failed**: the agent stopped on an error.
- **Mentions**: someone mentioned you in a workspace's [room](workspaces.md#the-room). The host that keeps the room tells
  you.

You hear about sessions you own, and about sessions you sent the latest message to in the last day (as long as you
can still read them). Turning notifications on is up to each person, on each device.

## Turning them on

- **Web**: **Settings → Notifications → Notifications on this device**. The browser asks for permission first. In
  browsers with Web Push (Chrome, Edge, Firefox, and Safari on macOS), notifications arrive even when no Pikibun tab is
  open, pushed by one of your own hosts while it is on. In other browsers, they arrive while a Pikibun tab is open.
  On iPhone and iPad, Safari allows Web Push only for a site added to the Home Screen: that is how a phone is told
  while Pikibun is closed.
- **Desktop and mobile apps**: **Settings → Notifications → Notifications on this device**. The system asks for
  permission first (on Windows and Linux there is no prompt). The app shows them while it's open, in front or behind
  other windows, by asking the hosts that run your sessions every 20 seconds. Phones pause an app in the background,
  so there they arrive once you're back in it.
- **The iPhone, iPad and Android apps get nothing while they're closed.** Pushing to them needs a sender with the
  Pikibun project's own key for Apple's or Google's push service, and no host has one
  ([why](design/mesh-notifications.md#the-phone-apps)). Add Pikibun on the web to the Home Screen, or use Chrome on
  Android, to be told while the app is closed. A push gateway that holds that key and forwards your hosts' encrypted
  pushes to the apps is built on the server's side; the apps don't use it yet
  ([the hub](design/mesh-hub.md#the-push-gateway-for-the-phone-apps)).

Clicking or tapping a notification opens its session, or the room you were mentioned in. A notification about the
session or room you're looking at isn't shown again as a banner.

## Where they come from

- **The session's host** keeps a day of notifications for each person it told. Your open apps and pages ask each host
  of yours and of your workspaces' members for theirs. A host that restarts forgets them.
- **Your own hosts** push to your browsers. Each browser subscribes with one of your hosts: the first you trust with
  your tokens, or else the first of your hosts. When a session on someone else's host needs you, that host tells your
  hosts, and yours push. While the host your browser subscribed with is off, nothing is pushed to it; an open page
  still shows what happened.

Under **Notify me when**, choose which events you get, on every device. Your hosts keep the choice; one that was off
when you changed it is given it the next time an app of yours opens this page. Turn off **Show details** to
keep session titles, and who mentioned you with what they wrote, off your lock screen. Notifications then only say
what happened (*A session finished.*).

**Devices** lists the browsers your hosts push to. **Remove** stops one. Removing one of your devices from your
identity stops its notifications too. **Send a test** sends a notification to all of them, and to your open apps.

## What passes through push services

Web Push goes through the browser maker's push service (Google, Mozilla, Apple or Microsoft). It is encrypted from
your host to your browser ([RFC 8291](https://www.rfc-editor.org/rfc/rfc8291)), so the push service only sees that a
message passed, when, and for which browser.

## For hosts

Web Push needs no setup. Each host makes its own Web Push (VAPID) key pair on first use and keeps it in
`notifications.json` in its mesh state directory, with your preferences and the browsers it pushes to. It sends only
to the push services above and to Pikibun's push gateway for the phone apps, `push.pikibun.com`, and needs outbound
HTTPS to them. A team that builds and signs its own app runs its own gateway (the server's `HUB_PUSH`, in
[the account service](self-hosting.md#the-push-gateway)) and names it to its hosts.

| Variable | Default | Meaning |
| --- | --- | --- |
| `PIKIBUN_WEB_PUSH_CONTACT` | the Pikibun project's repository | A `mailto:` or `https://` contact that push services may use to reach whoever runs the host |
| `PIKIBUN_PUSH_GATEWAYS` | none | More push gateways the host sends to, by host name and separated by commas (`push.team.example`), beside `push.pikibun.com`. Only their `/push/<id>` addresses, over HTTPS on port 443 |
